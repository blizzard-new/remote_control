"""Open the optional upstream Windows VDD setup using a pinned distribution."""
import os
import shutil
from zipfile import ZipFile

from .updates import DesktopUpdates, Release

NAME = "VDD.Control.25.7.23.zip"
PACKAGE = Release(
    "25.7.23", "https://github.com/VirtualDrivers/Virtual-Display-Driver/releases/download/25.7.23/" + NAME,
    "a701f2272e9fcf382849b24f913c6dd07597b3b1116525f2e90182f019609154", 71225903,
)


def open_setup():
    archive = DesktopUpdates(NAME).download(PACKAGE)
    directory = archive.parent
    try:
        with ZipFile(archive) as bundle:
            bundle.extractall(directory)
        archive.unlink()
        tool = directory / "VDD Control.exe"
        os.startfile(str(tool), cwd=str(directory))
    except BaseException:
        shutil.rmtree(directory, ignore_errors=True)
        raise
