import json
import sys
import tempfile
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from aritsia_worker import handle_request_json
from generated_image_copy import _new_image_descriptor, copy_generated_image_to_workspace, resolve_workspace_image


class GeneratedImageWorkspaceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.workspace = self.root / "Workspace"
        self.workspace.mkdir()
        self.source = self.root / "result.png"
        Image.new("RGB", (12, 8), (30, 60, 90)).save(self.source)

    def rpc(self, method, **params):
        response = json.loads(handle_request_json(json.dumps({"id": "test", "method": method, "params": params})))
        self.assertTrue(response["ok"], response.get("error"))
        return response["result"]

    def test_copy_and_resolve_return_authoritative_metadata_and_keep_source(self):
        source_bytes = self.source.read_bytes()
        copied = self.rpc(
            "copy_generated_image_to_workspace",
            workspace_root=str(self.workspace), source_path=str(self.source), target_name="美术样图",
        )
        self.assertEqual(copied, {"name": "美术样图.png", "relativePath": "美术样图.png", "mimeType": "image/png"})
        resolved = self.rpc("resolve_workspace_image", workspace_root=str(self.workspace), workspace_file=copied["relativePath"])
        self.assertEqual(resolved, {"path": str(self.workspace / "美术样图.png"), "mimeType": "image/png"})
        self.assertEqual(Path(resolved["path"]).read_bytes(), source_bytes)
        self.assertEqual(self.source.read_bytes(), source_bytes)

    def test_sniffs_jpeg_download_with_png_suffix_without_transcoding(self):
        Image.new("RGB", (4, 6)).save(self.source, format="JPEG")
        result = copy_generated_image_to_workspace(self.workspace, self.source)
        self.assertEqual(result, {"name": "result.jpg", "relativePath": "result.jpg", "mimeType": "image/jpeg"})
        self.assertEqual((self.workspace / "result.jpg").read_bytes(), self.source.read_bytes())
        alias = copy_generated_image_to_workspace(self.workspace, self.source, "art.jpeg")
        self.assertEqual(alias["mimeType"], "image/jpeg")
        with self.assertRaisesRegex(ValueError, "extension"):
            copy_generated_image_to_workspace(self.workspace, self.source, "wrong.png")
        self.assertFalse((self.workspace / "wrong.png").exists())

    def test_refuses_invalid_and_truncated_images_without_writing(self):
        png = self.source.read_bytes()
        for invalid in (b"<html>not an image</html>", png[: len(png) // 2]):
            self.source.write_bytes(invalid)
            with self.assertRaisesRegex(ValueError, "invalid or unsupported"):
                copy_generated_image_to_workspace(self.workspace, self.source)
            self.assertEqual(list(self.workspace.iterdir()), [])

    def test_rejects_reserved_names_paths_and_regular_collisions(self):
        target = self.workspace / "result.png"
        target.write_bytes(b"existing asset")
        for name in ("../result.png", "nested/result.png", "C:\\result.png", "CON.png", "COM¹.png", "x.png:stream", "bad.png."):
            with self.subTest(name=name), self.assertRaises(ValueError):
                copy_generated_image_to_workspace(self.workspace, self.source, name)
        with self.assertRaisesRegex(ValueError, "already exists"):
            copy_generated_image_to_workspace(self.workspace, self.source)
        self.assertEqual(target.read_bytes(), b"existing asset")
        self.assertFalse((self.root / "nested").exists())

    def test_copy_failure_removes_only_its_own_partial_file(self):
        def fail_copy(_source, target, _length):
            target.write(b"partial")
            raise OSError("Disk write failed")

        original = self.source.read_bytes()
        with patch("generated_image_copy.shutil.copyfileobj", side_effect=fail_copy):
            with self.assertRaisesRegex(OSError, "Disk write failed"):
                copy_generated_image_to_workspace(self.workspace, self.source)
        self.assertEqual(list(self.workspace.iterdir()), [])
        self.assertEqual(self.source.read_bytes(), original)

    def test_exclusive_copy_is_safe_when_requested_concurrently(self):
        def copy():
            try:
                copy_generated_image_to_workspace(self.workspace, self.source)
                return "copied"
            except ValueError as error:
                self.assertIn("already exists", str(error))
                return "collision"

        with ThreadPoolExecutor(max_workers=2) as pool:
            self.assertCountEqual(pool.map(lambda _: copy(), range(2)), ["copied", "collision"])
        self.assertEqual((self.workspace / "result.png").read_bytes(), self.source.read_bytes())

    def test_resolves_existing_nested_images_and_rejects_mislabeled_or_unsafe_paths(self):
        directory = self.workspace / "chapter one" / "assets"
        directory.mkdir(parents=True)
        photo = directory / "scene.jpg"
        Image.new("RGB", (10, 10)).save(photo, format="JPEG")
        photo.with_suffix(".png").write_bytes(photo.read_bytes())
        self.assertEqual(
            resolve_workspace_image(self.workspace, "chapter one/assets/scene.jpg"),
            {"path": str(photo), "mimeType": "image/jpeg"},
        )
        for bad in ("/result.png", "../result.png", "chapter one/../result.png", "chapter one/assets/scene.png", "chapter one//assets/scene.jpg"):
            with self.subTest(path=bad), self.assertRaises(ValueError):
                resolve_workspace_image(self.workspace, bad)

    def test_rejects_source_destination_and_intermediate_symlinks(self):
        source_alias = self.root / "source_alias.png"
        target_alias = self.workspace / "target_alias.png"
        directory_alias = self.workspace / "directory_alias"
        try:
            source_alias.symlink_to(self.source)
            target_alias.symlink_to(self.root / "nonexistent.png")
            directory_alias.symlink_to(self.root, target_is_directory=True)
        except OSError as error:
            self.skipTest(f"The host cannot create symbolic links: {error}")

        with self.assertRaisesRegex(ValueError, "symbolic link"):
            copy_generated_image_to_workspace(self.workspace, source_alias)
        with self.assertRaisesRegex(ValueError, "already exists"):
            copy_generated_image_to_workspace(self.workspace, self.source, target_alias.name)
        with self.assertRaisesRegex(ValueError, "symbolic link"):
            resolve_workspace_image(self.workspace, target_alias.name)
        with self.assertRaisesRegex(ValueError, "symbolic links"):
            resolve_workspace_image(self.workspace, "directory_alias/result.png")
        self.assertTrue(target_alias.is_symlink())
        self.assertFalse((self.root / "nonexistent.png").exists())

    def test_destination_creation_refuses_a_symlink_added_after_the_collision_check(self):
        destination = self.workspace / self.source.name
        outside = self.root / "uncreated.png"
        probe = self.root / "probe"
        try:
            probe.symlink_to(outside)
        except OSError as error:
            self.skipTest(f"The host cannot create symbolic links: {error}")

        def create_after_race(target, directory):
            destination.symlink_to(outside)
            return _new_image_descriptor(target, directory)

        with patch("generated_image_copy._new_image_descriptor", side_effect=create_after_race):
            with self.assertRaisesRegex(ValueError, "already exists"):
                copy_generated_image_to_workspace(self.workspace, self.source)
        self.assertTrue(destination.is_symlink())
        self.assertFalse(outside.exists())


if __name__ == "__main__":
    unittest.main()
