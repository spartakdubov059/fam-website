import bpy,math
bpy.ops.wm.read_factory_settings(use_empty=True)
s=bpy.context.scene
s.render.engine='CYCLES'
s.cycles.samples=6
s.cycles.use_denoising=False
s.render.film_transparent=True
s.render.resolution_x=s.render.resolution_y=320
s.render.resolution_percentage=100
s.render.filepath='//ice.png'
bpy.ops.object.camera_add(location=(0,0,6))
s.camera=bpy.context.object
s.camera.data.type='ORTHO'
s.camera.data.ortho_scale=2.3
for x,y,e in [(-2,3,420),(2,-2,160)]:
 bpy.ops.object.light_add(type='AREA',location=(x,y,3))
 bpy.context.object.data.energy=e
m=bpy.data.materials.new('Ice')
m.diffuse_color=(.48,.8,1,1)
m.metallic=.55
m.roughness=.24
for i in range(6):
 a=i*math.pi/3
 for t,b,l,w in [(0,0,1,.058),(.42,.82,.39,.042),(.42,-.82,.39,.042),(.68,.87,.27,.034),(.68,-.87,.27,.034)]:
  bpy.ops.mesh.primitive_ico_sphere_add(subdivisions=1,location=(t*math.cos(a)+l*.5*math.cos(a+b),t*math.sin(a)+l*.5*math.sin(a+b),0))
  o=bpy.context.object
  o.rotation_euler=(.2,0,a+b)
  o.scale=(l*.69,w,w)
  o.data.materials.append(m)
bpy.ops.render.render(write_still=True)
