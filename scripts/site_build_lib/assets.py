"""The address a page uses for a CSS, script or image file."""
import hashlib


def content_version(data):
    """What follows "?v=": it changes with the content, so browsers fetch a changed file again."""
    return hashlib.sha256(data).hexdigest()[:10]


def asset_url(root, path):
    return f'/{path}?v={content_version((root / path).read_bytes())}'
