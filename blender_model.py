"""Export one named Blender collection for a CUTROOM scene. Runs inside Blender."""

import argparse
from pathlib import Path
import sys
import tempfile


def export_model(collection_name, output):
    """Called from a connected Blender MCP session or from Blender's background CLI."""
    import bpy

    collection = bpy.data.collections.get(collection_name)
    if collection is None or not collection.all_objects:
        raise ValueError(f"Missing or empty Blender collection: {collection_name}")
    target = Path(output).resolve()
    if target.suffix.lower() != ".glb":
        raise ValueError("Choose a .glb output path.")
    target.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=target.parent) as temporary:
        model = Path(temporary) / "model.glb"
        status = bpy.ops.export_scene.gltf(
            filepath=str(model), export_format="GLB", collection=collection.name,
            export_yup=True, export_cameras=False, export_lights=False,
        )
        if "FINISHED" not in status or not model.is_file():
            raise RuntimeError(f"Blender could not export {collection_name}: {status}")
        model.replace(target)
    return {"path": str(target), "bytes": target.stat().st_size, "collection": collection.name}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--collection", required=True)
    parser.add_argument("--out", type=Path, required=True)
    options = parser.parse_args(sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else [])
    print(export_model(options.collection, options.out))
