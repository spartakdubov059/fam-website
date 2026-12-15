"""Run blender -b -t 1 -P studio.py beside figma.svg. Derived studio scene, not an original .blend."""
import bpy,re
from pathlib import Path
from mathutils import Vector
bpy.ops.wm.read_factory_settings(use_empty=True)
s=bpy.context.scene
path=Path('figma.svg').read_text().splitlines()[1].split('"')[1]
values=list(map(float,re.findall(r'[0-9.]+',path)))
p=[Vector(((x-122)/40,(68-y)/40,0)) for x,y in zip(values[::2],values[1::2])]
c=bpy.data.curves.new('Figma 4:7 · comparison only','CURVE')
c.dimensions='3D'; c.resolution_u=48; c.bevel_depth=18.5/40;c.bevel_resolution=10
curve=c.splines.new('BEZIER');curve.bezier_points.add(4)
for i,b in enumerate(curve.bezier_points):
 b.co=p[3*i]; b.handle_left_type=b.handle_right_type='FREE'
 b.handle_left=p[max(0,3*i-1)]; b.handle_right=p[min(12,3*i+1)]
o=bpy.data.objects.new('Волна · производная',c);s.collection.objects.link(o)
glass=bpy.data.materials.new('Frost');glass.use_nodes=True
bs=glass.node_tree.nodes.get('Principled BSDF')
for key,v in [('Base Color',(.33,.64,.98,1)),('Transmission Weight',.74),('IOR',1.49),('Roughness',.13)]:bs.inputs[key].default_value=v
c.materials.append(glass)
for point in [p[0],p[-1]]:
 bpy.ops.mesh.primitive_uv_sphere_add(radius=c.bevel_depth,location=point,segments=64,ring_count=32)
 bpy.context.object.data.materials.append(glass)
 bpy.ops.object.shade_smooth()
bpy.ops.object.camera_add(location=(0,0,9));s.camera=bpy.context.object;s.camera.data.type='ORTHO';s.camera.data.ortho_scale=6.1
s.render.resolution_x=1952;s.render.resolution_y=1088;s.render.resolution_percentage=100
s.render.engine='CYCLES';s.cycles.samples=32;s.render.film_transparent=True
s.world=bpy.data.worlds.new('Dusk');s.world.color=(.13,.21,.38)
for x,y,z in [(0,4,3),(-3,-3,1),(3,0,-2)]:
 bpy.ops.object.light_add(type='AREA',location=(x,y,z));l=bpy.context.object
 l.data.shape='RECTANGLE';l.data.size=5;l.data.size_y=.5;l.data.energy=360
 l.rotation_euler=(-l.location).to_track_quat('-Z','Y').to_euler()
bpy.ops.wm.save_as_mainfile(filepath=str(Path('volna-study.blend').resolve()))
