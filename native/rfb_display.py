"""A local-only framebuffer viewer using vncdotool's RFB protocol."""
from types import SimpleNamespace

from PIL import Image
from vncdotool import rfb, pixelformat


class DisplayClient(rfb.RFBClient):
    SUPPORTED_AUTHS = {rfb.AuthTypes.VNC_AUTHENTICATION}
    MAX_DESKTOP_SIZE = 16384

    def __init__(self, reader, writer, password):
        super().__init__()
        self.reader = reader
        self.factory = SimpleNamespace(password=password, shared=True)
        self.transport = SimpleNamespace(write=writer.write, loseConnection=writer.close)
        self.screen = None
        self.painted = False

    def vncConnectionMade(self):
        if not (0 < self.width <= self.MAX_DESKTOP_SIZE and 0 < self.height <= self.MAX_DESKTOP_SIZE
                and self.width * self.height <= 33554432):
            raise ValueError("Unsupported display size")
        self.factory.password = None
        self.setPixelFormat(rfb.PixelFormat())
        self.setEncodings([rfb.Encoding.RAW])
        self.screen = Image.new("RGB", (self.width, self.height))

    def updateRectangle(self, x, y, width, height, data, pixel_format):
        if width and height:
            pixels = Image.frombytes("RGB", (width, height), data, "raw", pixelformat.raw_mode(pixel_format))
            self.screen.paste(pixels, (x, y))

    def commitUpdate(self, rectangles=None):
        self.painted = bool(rectangles)

    async def read(self):
        packet = await self.reader.read(262144)
        if not packet:
            raise ConnectionError()
        self.dataReceived(packet)
        if self._aborted:
            raise PermissionError()

    async def ready(self):
        while self.screen is None:
            await self.read()

    async def frame(self, incremental):
        self.painted = False
        self.framebufferUpdateRequest(incremental=incremental)
        while not self.painted:
            await self.read()
        return self.screen.copy()
