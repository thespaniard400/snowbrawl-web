"""Convert Snowbrawl FBX rigged characters + animation clips into multi-clip GLBs via Blender 3.0.

Usage:
  "C:\Program Files\Blender Foundation\Blender 3.0\blender.exe" --background --python scripts/convert_characters.py
"""
import os
import sys
import bpy

ART_ROOT = r"Z:\Snowbrawl\Art"
OUT_DIR = r"Z:\SnowbrawlWeb\public\assets\characters"

KID_CLIPS = ["Idle", "Walk", "Run", "Throw", "Flail", "Cheer", "Pack", "Build", "Stuck"]


def clear_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)


def setup_material(mesh_obj, tex_path):
    mat = bpy.data.materials.new(name=mesh_obj.name + "_Mat")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.inputs["Roughness"].default_value = 0.8
    bsdf.inputs["Specular"].default_value = 0.25
    tex = nt.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(tex_path)
    nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    mesh_obj.data.materials.clear()
    mesh_obj.data.materials.append(mat)


def check_vertex_alpha(mesh_obj):
    vcols = mesh_obj.data.vertex_colors
    if not vcols:
        print(f"[chars] WARNING: {mesh_obj.name} has NO vertex_colors!")
        return False
    layer = vcols.active
    alphas = [loop.color[3] for loop in layer.data]
    min_a = min(alphas)
    max_a = max(alphas)
    mid_count = sum(1 for a in alphas if 0.1 < a < 0.9)
    print(f"[chars] {mesh_obj.name} vertex_colors '{layer.name}': loops={len(alphas)}, alpha min={min_a:.3f} max={max_a:.3f} mid={mid_count}")
    return min_a < 0.1 and max_a > 0.9


def append_anim_clips(armature, clip_specs):
    if not armature.animation_data:
        armature.animation_data_create()
    # Clear any leftover action on the base skeleton
    armature.animation_data.action = None
    existing_tracks = list(armature.animation_data.nla_tracks)
    for t in existing_tracks:
        armature.animation_data.nla_tracks.remove(t)

    imported_names = []
    for clip_name, fbx_path in clip_specs:
        before_objs = set(bpy.data.objects)
        before_actions = set(bpy.data.actions)
        bpy.ops.import_scene.fbx(filepath=fbx_path, automatic_bone_orientation=False)
        new_objs = [o for o in bpy.data.objects if o not in before_objs]
        new_actions = [a for a in bpy.data.actions if a not in before_actions]

        action = None
        for o in new_objs:
            if o.type == "ARMATURE" and o.animation_data and o.animation_data.action:
                action = o.animation_data.action
                break
        if action is None and new_actions:
            action = new_actions[0]

        if action is None:
            raise RuntimeError(f"No action imported from {fbx_path}")

        action.name = clip_name
        action.use_fake_user = True
        track = armature.animation_data.nla_tracks.new()
        track.name = clip_name
        start_f = int(round(action.frame_range[0]))
        strip = track.strips.new(clip_name, start_f, action)
        strip.name = clip_name
        imported_names.append(f"{clip_name}({action.frame_range[0]:.0f}..{action.frame_range[1]:.0f})")

        # Clean up temporary imported objects
        for o in new_objs:
            bpy.data.objects.remove(o, do_unlink=True)

    return imported_names


def export_character(name, skel_fbx, tex_path, clip_specs, out_glb, expect_alpha=False):
    clear_scene()
    bpy.ops.import_scene.fbx(filepath=skel_fbx, automatic_bone_orientation=False)
    arm = next((o for o in bpy.data.objects if o.type == "ARMATURE"), None)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if arm is None or not meshes:
        raise RuntimeError(f"Missing armature or mesh in {skel_fbx}")

    # Normalize Houdini/Blender 0.01 cm->m armature scale mismatch so skeleton & mesh share 1:1 meters
    max_arm_s = max(abs(s) for s in arm.scale)
    max_mesh_h = max((max(v.co.y for v in m.data.vertices) - min(v.co.y for v in m.data.vertices)) for m in meshes)
    if max_arm_s < 0.05 and max_mesh_h > 10.0:
        sx, sy, sz = arm.scale.x, arm.scale.y, arm.scale.z
        arm.scale = (1.0, 1.0, 1.0)
        for m in meshes:
            for v in m.data.vertices:
                v.co.x *= sx
                v.co.y *= sy
                v.co.z *= sz
            m.data.update()

    for m in meshes:
        setup_material(m, tex_path)
        if expect_alpha:
            ok = check_vertex_alpha(m)
            if not ok:
                raise RuntimeError(f"{name}: vertex alpha mask missing or constant in {skel_fbx}")

    clips = append_anim_clips(arm, clip_specs)

    # Reset rest pose cleanly on exported default pose while keeping NLA tracks intact
    arm.animation_data.action = None
    for pb in arm.pose.bones:
        pb.location = (0.0, 0.0, 0.0)
        pb.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
        pb.rotation_euler = (0.0, 0.0, 0.0)
        pb.scale = (1.0, 1.0, 1.0)

    mesh_y_min = min(min(v.co.y for v in m.data.vertices) for m in meshes)
    mesh_y_max = max(max(v.co.y for v in m.data.vertices) for m in meshes)
    bone_y_min = min(b.head_local.y for b in arm.data.bones)
    bone_y_max = max(b.head_local.y for b in arm.data.bones)
    print(f"[chars] {name} normalized bounds: meshY=[{mesh_y_min:.3f}, {mesh_y_max:.3f}] boneY=[{bone_y_min:.3f}, {bone_y_max:.3f}] armScale={tuple(round(s,3) for s in arm.scale)}")

    bpy.ops.object.select_all(action="DESELECT")
    arm.select_set(True)
    for m in meshes:
        m.select_set(True)
    bpy.context.view_layer.objects.active = arm

    os.makedirs(os.path.dirname(out_glb), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out_glb,
        export_format="GLB",
        use_selection=True,
        export_yup=True,
        export_apply=False,
        export_colors=True,
        export_normals=True,
        export_texcoords=True,
        export_materials="EXPORT",
        export_animations=True,
        export_nla_strips=True,
        export_def_bones=False,
    )
    verts = sum(len(m.data.vertices) for m in meshes)
    bones = len(arm.data.bones)
    size_kb = os.path.getsize(out_glb) / 1024.0
    print(f"[chars] exported {name} -> {out_glb} ({size_kb:.1f} KB): {verts} verts, {bones} bones, clips={clips}")


def main():
    os.makedirs(OUT_DIR, exist_ok=True)
    export_character(
        "kid",
        os.path.join(ART_ROOT, r"Characters\kid\export\SK_KidHQ.fbx"),
        os.path.join(ART_ROOT, r"Characters\kid\export\T_KidHQ_BaseColor.png"),
        [(c, os.path.join(ART_ROOT, rf"Characters\kid\export\A_Kid_{c}.fbx")) for c in KID_CLIPS],
        os.path.join(OUT_DIR, "kid.glb"),
        expect_alpha=True,
    )
    export_character(
        "santa",
        os.path.join(ART_ROOT, r"Characters\santa\export\SK_Santa.fbx"),
        os.path.join(ART_ROOT, r"Characters\santa\export\T_Santa_BaseColor.png"),
        [("SitWave", os.path.join(ART_ROOT, r"Characters\santa\export\A_Santa_SitWave.fbx"))],
        os.path.join(OUT_DIR, "santa.glb"),
        expect_alpha=False,
    )
    export_character(
        "reindeer",
        os.path.join(ART_ROOT, r"Characters\reindeer\export\SK_Reindeer.fbx"),
        os.path.join(ART_ROOT, r"Characters\reindeer\export\T_Reindeer_BaseColor.png"),
        [("Prance", os.path.join(ART_ROOT, r"Characters\reindeer\export\A_Reindeer_Prance.fbx"))],
        os.path.join(OUT_DIR, "reindeer.glb"),
        expect_alpha=False,
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"[chars] ERROR: {exc}", file=sys.stderr)
        sys.exit(1)
