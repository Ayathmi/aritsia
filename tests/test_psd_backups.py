import os
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "python"))

from psd_engine import create_sample_psd, list_psd_backups, merge_image_into_psd, restore_psd_backup


class PsdBackupTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.target = self.root / "hero.psd"
        self.image = self.root / "item.png"
        self.backups = self.root / "backups"
        create_sample_psd(str(self.target), 64, 64)
        Image.new("RGBA", (32, 32), (40, 80, 120, 255)).save(self.image)

    def overwrite(self, retention=5):
        result = merge_image_into_psd(
            str(self.target), str(self.image), str(self.target), mode="overwrite",
            backup_dir=str(self.backups), backup_retention=retention,
        )
        return Path(result["backupPath"])

    def test_overwrite_and_restore_with_a_frozen_clock(self):
        original = self.target.read_bytes()
        with patch("psd_engine.datetime") as clock:
            clock.now.return_value = datetime(2026, 1, 1)
            first = self.overwrite()
            edited = self.target.read_bytes()
            second = self.overwrite()
            newest = self.target.read_bytes()
            result = restore_psd_backup(str(first), str(self.target), str(self.backups))

        before_restore = Path(result["preRestoreBackup"])
        self.assertEqual(len({first, second, before_restore}), 3)
        self.assertNotEqual(original, edited)
        self.assertNotEqual(edited, newest)
        self.assertEqual(first.read_bytes(), original)
        self.assertEqual(second.read_bytes(), edited)
        self.assertEqual(before_restore.read_bytes(), newest)
        self.assertEqual(self.target.read_bytes(), original)

    def test_retention_preserves_the_selected_oldest_backup(self):
        original = self.target.read_bytes()
        selected = self.overwrite()
        edited = self.target.read_bytes()
        os.utime(selected, (100, 100))
        for index in range(12):
            path = self.backups / f"hero__backup_{index}.psd"
            path.write_bytes(edited)
            os.utime(path, (200 + index, 200 + index))
        result = restore_psd_backup(str(selected), str(self.target), str(self.backups))
        listing = list_psd_backups(str(self.target), str(self.backups))
        self.assertEqual(len(listing), 10)
        self.assertEqual(self.target.read_bytes(), original)
        self.assertEqual(selected.read_bytes(), original)
        self.assertEqual(Path(result["preRestoreBackup"]).read_bytes(), edited)
        self.assertFalse((self.backups / "hero__backup_0.psd").exists())
        latest = self.overwrite(retention=1)
        self.assertEqual(list(self.backups.iterdir()), [latest])
        self.assertEqual(latest.read_bytes(), original)

    def test_backup_write_failure_never_overwrites_the_original(self):
        selected = self.overwrite()
        original = selected.read_bytes()
        edited = self.target.read_bytes()

        def interrupted_copy(source, target):
            target.write(source.read(12))
            raise OSError("Disk full")

        with patch("psd_engine.shutil.copyfileobj", side_effect=interrupted_copy):
            with self.assertRaisesRegex(OSError, "Disk full"):
                restore_psd_backup(str(selected), str(self.target), str(self.backups))
            with self.assertRaisesRegex(OSError, "Disk full"):
                self.overwrite()
        self.assertEqual(list(self.backups.iterdir()), [selected])
        self.assertEqual(self.target.read_bytes(), edited)
        self.assertEqual(selected.read_bytes(), original)

    def test_restore_without_explicit_directory_and_failed_stage(self):
        selected = self.overwrite()
        edited = self.target.read_bytes()
        with patch("psd_engine.shutil.copy2", side_effect=OSError("Copy failed")):
            with self.assertRaisesRegex(OSError, "Copy failed"):
                restore_psd_backup(str(selected), str(self.target))
        self.assertEqual(self.target.read_bytes(), edited)
        self.assertEqual(list(self.root.glob(".aritsia_restore_*")), [])
        result = restore_psd_backup(str(selected), str(self.target))
        self.assertEqual(Path(result["preRestoreBackup"]).read_bytes(), edited)
        self.target.unlink()
        result = restore_psd_backup(str(selected), str(self.target))
        self.assertIsNone(result["preRestoreBackup"])
        self.assertEqual(self.target.read_bytes(), selected.read_bytes())


if __name__ == "__main__":
    unittest.main()
