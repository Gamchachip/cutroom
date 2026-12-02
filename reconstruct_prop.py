"""Reconstruct one game prop with the optional TripoSR environment."""
import argparse
import hashlib
import math
import os
from pathlib import Path
import sys
import tempfile


UPSTREAM = Path(__file__).resolve().parent / ".cutroom-work" / "triposr-upstream"
MODEL_REPO = "stabilityai/TripoSR"
MODEL_REVISION = "5b521936b01fbe1890f6f9baed0254ab6351c04a"
WEIGHT_SHA256 = "429e2c6b22a0923967459de24d67f05962b235f79cde6b032aa7ed2ffcd970ee"


def read_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path, help="One isolated game sprite or photo")
    parser.add_argument("--out", type=Path, required=True, help="Output .glb file")
    parser.add_argument("--repo", type=Path, default=UPSTREAM, help="TripoSR checkout")
    parser.add_argument("--model-dir", type=Path, help="Local config.yaml and model.ckpt")
    parser.add_argument("--device", choices=("auto", "cuda", "cpu"), default="auto")
    parser.add_argument("--resolution", type=int, default=128, help="Mesh sampling grid size")
    args = parser.parse_args()
    if not args.image.is_file():
        parser.error(f"Input image does not exist: {args.image}")
    if args.out.suffix.lower() != ".glb":
        parser.error("--out must be a .glb file")
    if not (args.repo / "tsr" / "system.py").is_file():
        parser.error("TripoSR checkout not found. See docs/triposr.md or pass --repo.")
    if not 32 <= args.resolution <= 512:
        parser.error("--resolution must be between 32 and 512")
    return args


def model_directory(local_dir):
    if local_dir is None:
        from huggingface_hub import snapshot_download
        local_dir = Path(snapshot_download(
            repo_id=MODEL_REPO, revision=MODEL_REVISION,
            allow_patterns=["config.yaml", "model.ckpt"],
        ))
    digest = hashlib.sha256()
    with (local_dir / "model.ckpt").open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    if digest.hexdigest() != WEIGHT_SHA256:
        raise ValueError("Model checksum differs from the published TripoSR checkpoint.")
    return str(local_dir)


def prepare_input(path):
    from PIL import Image, ImageOps
    from tsr.utils import remove_background

    with Image.open(path) as source:
        image = ImageOps.exif_transpose(source).convert("RGBA")
    if image.getchannel("A").getextrema()[0] == 255:
        image = remove_background(image)
    bounds = image.getchannel("A").getbbox()
    if not bounds:
        raise ValueError("The input contains no visible foreground.")
    crop = image.crop(bounds)
    side = math.ceil(max(crop.size) / 0.85)
    canvas = Image.new("RGB", (side, side), (128, 128, 128))
    canvas.paste(crop, ((side - crop.width) // 2, (side - crop.height) // 2), crop)
    return canvas


def assign_matte_material(gltf):
    gltf["materials"] = [{
        "name": "Painted prop",
        "pbrMetallicRoughness": {"metallicFactor": 0.0, "roughnessFactor": 0.82},
    }]
    for mesh in gltf["meshes"]:
        for primitive in mesh["primitives"]:
            primitive["material"] = 0


def main():
    args = read_args()
    sys.path.insert(0, str(args.repo.resolve()))
    try:
        import torch
        import trimesh
        from tsr.system import TSR
        from tsr.utils import to_gradio_3d_orientation
    except ImportError as error:
        raise SystemExit(f"{error}. Run with the optional environment in docs/triposr.md.")

    device = args.device
    if device == "auto":
        device = "cuda" if torch.cuda.is_available() else "cpu"
    if device == "cuda" and not torch.cuda.is_available():
        raise SystemExit("This PyTorch installation does not have an available CUDA device.")
    print(f"Loading TripoSR on {device}", flush=True)
    image = prepare_input(args.image)
    model = TSR.from_pretrained(model_directory(args.model_dir), "config.yaml", "model.ckpt")
    model.eval().to(device)
    model.renderer.set_chunk_size(8192)
    print(f"Reconstructing {args.image.name} at resolution {args.resolution}", flush=True)
    with torch.inference_mode():
        codes = model([image], device=device)
        mesh = model.extract_mesh(codes, has_vertex_color=True, resolution=args.resolution)[0]
    if mesh.is_empty or len(mesh.faces) == 0:
        raise ValueError("TripoSR did not find a surface in this image.")
    to_gradio_3d_orientation(mesh)
    scene = trimesh.Scene()
    scene.add_geometry(mesh, node_name=args.image.stem, geom_name=args.image.stem)
    scene.metadata.update(source_image=args.image.name, model=MODEL_REPO, revision=MODEL_REVISION)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=args.out.parent, suffix=".glb", delete=False) as stream:
        temp = Path(stream.name)
    try:
        scene.export(str(temp), include_normals=True, tree_postprocessor=assign_matte_material)
        os.replace(temp, args.out)
    finally:
        temp.unlink(missing_ok=True)
    print(f"{args.out.resolve()} ({len(mesh.vertices):,} vertices, {len(mesh.faces):,} faces)")


if __name__ == "__main__":
    main()
