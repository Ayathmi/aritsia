"""Copy an existing generated image into a workspace without changing its bytes."""

from __future__ import annotations

import os
import re
import shutil
import stat
import tempfile
from contextlib import ExitStack, contextmanager
from pathlib import Path

from PIL import Image

from security_limits import MAX_GIF_FRAMES, MAX_IMAGE_FILE_BYTES, MAX_IMAGE_PIXELS, validate_image_dimensions


_FORMATS = {
    "PNG": ("image/png", ".png"),
    "JPEG": ("image/jpeg", ".jpg", ".jpeg"),
    "WEBP": ("image/webp", ".webp"),
    "GIF": ("image/gif", ".gif"),
    "BMP": ("image/bmp", ".bmp"),
}
_EXTENSIONS = {suffix for _, *suffixes in _FORMATS.values() for suffix in suffixes}
_RESERVED_DEVICE_NAME = re.compile(r"(?:CON|PRN|AUX|NUL|CLOCK\$|CONIN\$|CONOUT\$|(?:COM|LPT)[1-9¹²³])\Z", re.I)
_UNSAFE_NAME_CHAR = re.compile(r'[<>:"/\\|?*\x00-\x1f\x7f-\x9f]')
_COPY_CHUNK_SIZE = 1024 * 1024

if os.name == "nt":
    import ctypes
    import msvcrt
    from ctypes import wintypes

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _create_file = _kernel32.CreateFileW
    _create_file.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p,
                            wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    _create_file.restype = wintypes.HANDLE
    _close_handle = _kernel32.CloseHandle
    _close_handle.argtypes = [wintypes.HANDLE]
    _close_handle.restype = wintypes.BOOL

    _FILE_FLAG_OPEN_REPARSE_POINT = 0x00200000
    _FILE_FLAG_BACKUP_SEMANTICS = 0x02000000
    _FILE_SHARE_READ = 0x00000001
    _FILE_SHARE_WRITE = 0x00000002
    _FILE_READ_ATTRIBUTES = 0x00000080
    _GENERIC_WRITE = 0x40000000
    _CREATE_NEW = 1
    _OPEN_EXISTING = 3


def _windows_handle(path, access, share, disposition, flags=0):
    handle = _create_file(os.fspath(path), access, share, None, disposition,
                          flags | _FILE_FLAG_OPEN_REPARSE_POINT, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    return handle


def _new_image_descriptor(target, directory):
    if os.name == "nt":
        # The CRT can follow a dangling Windows symlink even with O_CREAT | O_EXCL.
        handle = _windows_handle(target, _GENERIC_WRITE, _FILE_SHARE_READ, _CREATE_NEW)
        try:
            return msvcrt.open_osfhandle(handle, os.O_WRONLY | os.O_BINARY)
        except BaseException:
            _close_handle(handle)
            raise
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0)
    return os.open(target, flags, 0o666, dir_fd=directory)


def _validate_name(target_name: str, *, allow_hidden: bool = False) -> None:
    if (
        not isinstance(target_name, str)
        or not target_name
        or target_name != target_name.strip()
        or (not allow_hidden and target_name.startswith("."))
        or target_name.endswith(".")
        or _UNSAFE_NAME_CHAR.search(target_name)
        or _RESERVED_DEVICE_NAME.fullmatch(target_name.split(".", 1)[0].rstrip())
    ):
        raise ValueError("Use a plain image filename without a directory or reserved characters.")
    try:
        length = len(target_name.encode("utf-8"))
    except UnicodeEncodeError:
        raise ValueError("The image filename contains invalid Unicode.") from None
    if length > 255:
        raise ValueError("The image filename is too long.")


def _target_name(source: Path, target_name: str | None, suffixes: list[str]) -> str:
    default_suffix = source.suffix if source.suffix.lower() in suffixes else suffixes[0]
    if target_name is None:
        target_name = source.stem + default_suffix
    _validate_name(target_name)
    extension = Path(target_name).suffix.lower()
    if extension and extension not in suffixes:
        raise ValueError(f"The filename must use the {default_suffix.lower()} extension for this image.")
    name = target_name if extension else target_name + default_suffix
    if not extension:
        _validate_name(name)
    return name


def _snapshot_source(source: Path | str, snapshot, *, directory: int | None = None) -> os.stat_result:
    try:
        initial = os.stat(source, dir_fd=directory, follow_symlinks=False)
    except FileNotFoundError:
        raise ValueError("The image does not exist.") from None
    if not stat.S_ISREG(initial.st_mode):
        raise ValueError("The image must be a regular file, not a symbolic link.")
    flags = os.O_RDONLY | getattr(os, "O_BINARY", 0) | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(source, flags, dir_fd=directory), "rb") as reader:
        current = os.fstat(reader.fileno())
        if not stat.S_ISREG(current.st_mode) or not os.path.samestat(initial, current):
            raise ValueError("The generated image changed before it could be opened.")
        if current.st_size > MAX_IMAGE_FILE_BYTES:
            raise ValueError("The generated image exceeds the maximum safe size.")
        size = 0
        while chunk := reader.read(_COPY_CHUNK_SIZE):
            size += len(chunk)
            if size > MAX_IMAGE_FILE_BYTES:
                raise ValueError("The generated image exceeds the maximum safe size.")
            snapshot.write(chunk)
        final = os.fstat(reader.fileno())
        if size != current.st_size or final.st_size != size or final.st_mtime_ns != current.st_mtime_ns:
            raise ValueError("The generated image changed while it was being copied.")
        return final


def _verify_image(snapshot) -> str:
    try:
        snapshot.seek(0)
        with Image.open(snapshot, formats=list(_FORMATS)) as image:
            image_format = image.format
            validate_image_dimensions(*image.size)
            image.verify()

        # verify() checks file records where available. Decoding detects truncation in other formats.
        snapshot.seek(0)
        with Image.open(snapshot, formats=list(_FORMATS)) as image:
            total_pixels = 0
            for frame in range(MAX_GIF_FRAMES + 1):
                try:
                    image.seek(frame)
                except EOFError:
                    break
                if frame == MAX_GIF_FRAMES:
                    raise ValueError("The generated image has too many animation frames.")
                validate_image_dimensions(*image.size)
                total_pixels += image.width * image.height
                if total_pixels > MAX_IMAGE_PIXELS:
                    raise ValueError("The generated image exceeds the safe total pixel limit.")
                image.load()
    except (OSError, EOFError, SyntaxError, Image.DecompressionBombError):
        raise ValueError("The generated image is invalid or unsupported.") from None

    if image_format not in _FORMATS:
        raise ValueError("Unsupported generated image format.")
    return image_format


@contextmanager
def _open_workspace_directory(root: Path | str, identity, *, parent_directory: int | None = None):
    if os.name == "nt":
        # Keep the directory open without share-delete permission while accessing its children.
        handle = _windows_handle(root, _FILE_READ_ATTRIBUTES, _FILE_SHARE_READ | _FILE_SHARE_WRITE,
                                 _OPEN_EXISTING, _FILE_FLAG_BACKUP_SEMANTICS)
        try:
            if not os.path.samestat(identity, Path(root).lstat()):
                raise ValueError("The active workspace directory changed before the operation.")
            yield None
        finally:
            _close_handle(handle)
        return
    if os.open not in os.supports_dir_fd:
        yield None
        return
    flags = os.O_RDONLY | getattr(os, "O_DIRECTORY", 0) | getattr(os, "O_NOFOLLOW", 0)
    directory = os.open(root, flags, dir_fd=parent_directory)
    try:
        if not os.path.samestat(identity, os.fstat(directory)):
            raise ValueError("The active workspace directory changed before the copy.")
        yield directory
    finally:
        os.close(directory)


def _write_exclusive(root: Path, root_identity, name: str, snapshot) -> None:
    with _open_workspace_directory(root, root_identity) as directory:
        target = name if directory is not None else root / name
        if not os.path.samestat(root_identity, root.lstat()):
            raise ValueError("The active workspace directory changed before the copy.")
        try:
            os.stat(target, dir_fd=directory, follow_symlinks=False)
        except FileNotFoundError:
            pass
        else:
            raise ValueError("An item with that image name already exists in the workspace.")
        try:
            descriptor = _new_image_descriptor(target, directory)
        except FileExistsError:
            raise ValueError("An item with that image name already exists in the workspace.") from None

        written = os.fstat(descriptor)
        try:
            with os.fdopen(descriptor, "wb") as output:
                snapshot.seek(0)
                shutil.copyfileobj(snapshot, output, _COPY_CHUNK_SIZE)
            if (
                not os.path.samestat(root_identity, root.lstat())
                or not os.path.samestat(written, os.stat(target, dir_fd=directory, follow_symlinks=False))
            ):
                raise ValueError("The active workspace changed during the image copy.")
        except BaseException:
            # Preserve any replacement that appeared at the target while handling a failed write.
            try:
                if os.path.samestat(written, os.stat(target, dir_fd=directory, follow_symlinks=False)):
                    os.unlink(target, dir_fd=directory)
            except OSError:
                pass
            raise


def _workspace_identity(workspace_root: str) -> tuple[Path, os.stat_result]:
    try:
        root = Path(workspace_root).resolve(strict=True)
    except (FileNotFoundError, NotADirectoryError):
        raise ValueError("An existing workspace directory is required.") from None
    root_identity = root.lstat()
    if not stat.S_ISDIR(root_identity.st_mode):
        raise ValueError("An existing workspace directory is required.")
    return root, root_identity


def copy_generated_image_to_workspace(workspace_root: str, source_path: str, target_name: str | None = None) -> dict[str, str]:
    """Copy a trusted generated result to a new direct child of the canonical workspace."""
    root, root_identity = _workspace_identity(workspace_root)
    source = Path(source_path)
    if not source.is_absolute():
        raise ValueError("The generated image source is invalid.")
    if source.suffix.lower() not in _EXTENSIONS:
        raise ValueError("Unsupported generated image extension.")
    with tempfile.TemporaryFile() as snapshot:
        _snapshot_source(source, snapshot)
        image_format = _verify_image(snapshot)
        mime_type, *suffixes = _FORMATS[image_format]
        name = _target_name(source, target_name, suffixes)
        _write_exclusive(root, root_identity, name, snapshot)

    return {"name": name, "relativePath": name, "mimeType": mime_type}


def resolve_workspace_image(workspace_root: str, workspace_file: str) -> dict[str, str]:
    """Validate a workspace image reference for internal consumers of its path."""
    root, root_identity = _workspace_identity(workspace_root)
    if not isinstance(workspace_file, str):
        raise ValueError("Use an image path relative to the active workspace.")
    parts = workspace_file.split("/")
    for part in parts:
        _validate_name(part, allow_hidden=True)
    full_path = root.joinpath(*parts)
    if full_path.suffix.lower() not in _EXTENSIONS:
        raise ValueError("Unsupported workspace image extension.")

    directories = [(root, root_identity)]
    with ExitStack() as resources:
        directory = resources.enter_context(_open_workspace_directory(root, root_identity))
        parent = root
        for segment in parts[:-1]:
            parent /= segment
            entry = segment if directory is not None else parent
            try:
                identity = os.stat(entry, dir_fd=directory, follow_symlinks=False)
            except FileNotFoundError:
                raise ValueError("An image directory does not exist in the active workspace.") from None
            is_junction = getattr(identity, "st_reparse_tag", None) == getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", 0xA0000003)
            if not stat.S_ISDIR(identity.st_mode) or is_junction:
                raise ValueError("Image directories cannot be symbolic links or junctions.")
            directory = resources.enter_context(_open_workspace_directory(entry, identity, parent_directory=directory))
            directories.append((parent, identity))

        snapshot = resources.enter_context(tempfile.TemporaryFile())
        target = parts[-1] if directory is not None else full_path
        source_identity = _snapshot_source(target, snapshot, directory=directory)
        image_format = _verify_image(snapshot)
        mime_type, *suffixes = _FORMATS[image_format]
        if full_path.suffix.lower() not in suffixes:
            raise ValueError(f"The filename must use the {suffixes[0]} extension for this image.")
        current = os.stat(target, dir_fd=directory, follow_symlinks=False)
        if (
            any(not os.path.samestat(identity, folder.lstat()) for folder, identity in directories)
            or not os.path.samestat(source_identity, current)
            or current.st_mtime_ns != source_identity.st_mtime_ns
            or current.st_size != source_identity.st_size
        ):
            raise ValueError("The workspace image changed while it was being opened.")
    return {"path": str(full_path), "mimeType": mime_type}
