"""Product image cutouts that preserve the source pixel grid and colors."""
import io
from statistics import median
from threading import Lock

from PIL import Image, ImageChops, ImageOps

MODEL = "birefnet-general-lite"
MODEL_SIDE = 1024
MAX_PIXELS = 24_000_000
_session_lock = Lock()
_session = None


def _foreground_mask(image):
    global _session
    contained = ImageOps.contain(image, (MODEL_SIDE, MODEL_SIDE), Image.Resampling.LANCZOS)
    width, height = contained.size
    corners = [contained.getpixel(xy) for xy in ((0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1))]
    padding = tuple(round(median(channel)) for channel in zip(*corners))
    left, top = (MODEL_SIDE - width) // 2, (MODEL_SIDE - height) // 2
    canvas = Image.new("RGB", (MODEL_SIDE, MODEL_SIDE), padding)
    canvas.paste(contained, (left, top))
    with _session_lock:
        if _session is None:
            from onnxruntime import SessionOptions
            from rembg import new_session

            options = SessionOptions()
            options.intra_op_num_threads = 4
            options.inter_op_num_threads = 1
            _session = new_session(MODEL, sess_opts=options, providers=["CPUExecutionProvider"])
        mask = _session.predict(canvas)[0]
    mask = mask.crop((left, top, left + width, top + height))
    return mask.resize(image.size, Image.Resampling.LANCZOS).point(
        [0 if level < 6 else 255 if level > 249 else level for level in range(256)]
    )


def cutout_png(raw):
    with Image.open(io.BytesIO(raw), formats=("PNG", "JPEG", "WEBP")) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("Use uma imagem de até 24 megapixels.")
        if getattr(source, "is_animated", False):
            raise ValueError("Use uma imagem estática em PNG, JPG ou WebP.")
        profile = source.info.get("icc_profile")
        image = ImageOps.exif_transpose(source).convert("RGBA")
    original_alpha = image.getchannel("A")
    if not original_alpha.getbbox():
        raise ValueError("A imagem está totalmente transparente.")

    # Retain an existing cutout when the canvas corners are already transparent.
    width, height = image.size
    corners = ((0, 0), (width - 1, 0), (0, height - 1), (width - 1, height - 1))
    if max(original_alpha.getpixel(xy) for xy in corners) > 8:
        inference = Image.new("RGB", image.size, "white")
        inference.paste(image, mask=original_alpha)
        predicted = _foreground_mask(inference)
        alpha = ImageChops.darker(original_alpha, predicted)
        if not alpha.getbbox():
            raise ValueError("Não foi possível identificar o produto na foto. Tente outra imagem.")
        image.putalpha(alpha)

    output = io.BytesIO()
    image.save(output, format="PNG", icc_profile=profile)
    return output.getvalue()
