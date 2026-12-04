import base64
import io
import tempfile
import unittest
from pathlib import Path
from PIL import Image
from connect import read_image

class ImageTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name).resolve()
        self.allowed=self.root/"allowed"
        self.allowed.mkdir()
        self.path=self.allowed/"render.png"
        Image.new("RGB",(2000,1000),(50,100,150)).save(self.path)

    def test_preview(self):
        result=read_image({"path":str(self.path)},[self.allowed])
        self.assertFalse(result["isError"])
        item=result["content"][1]
        self.assertEqual(item["type"],"image")
        self.assertEqual(item["mimeType"],"image/jpeg")
        with Image.open(io.BytesIO(base64.b64decode(item["data"]))) as preview:
            self.assertEqual(preview.size,(1024,512))

    def test_disabled(self):
        self.assertTrue(read_image({"path":str(self.path)},[])["isError"])

    def test_outside(self):
        path=self.root/"private.png"
        Image.new("RGB",(10,10)).save(path)
        self.assertTrue(read_image({"path":str(path)},[self.allowed])["isError"])
        link=self.allowed/"escape.png"
        link.symlink_to(path)
        self.assertTrue(read_image({"path":str(link)},[self.allowed])["isError"])

    def test_invalid_image(self):
        path=self.allowed/"invalid.png"
        path.write_text("not an image")
        self.assertTrue(read_image({"path":str(path)},[self.allowed])["isError"])

    def test_size(self):
        for size in (0,1537,True,"512"):
            self.assertTrue(read_image({"path":str(self.path),"max_size":size},[self.allowed])["isError"])

    def test_jpeg_and_webp(self):
        for ext in ("jpg","webp"):
            path=self.allowed/("render."+ext)
            Image.new("RGB",(200,100)).save(path)
            self.assertFalse(read_image({"path":str(path),"max_size":128},[self.allowed])["isError"])
