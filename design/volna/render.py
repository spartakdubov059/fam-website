"""Material study from the 271 x 142 visual reference. Not an original master."""
import numpy as np,re
from PIL import Image,ImageColor,ImageDraw
from scipy.ndimage import distance_transform_edt,gaussian_filter
from pathlib import Path
src=Path('volna-trace.svg').read_text()
path=src.split(' d="')[1].split('"')[0]
p=np.array(list(map(float,re.findall(r'[0-9.]+',path)))).reshape(-1,2)
S=8
h,w=142*S,271*S
poly=[]
t=np.linspace(0,1,160)[:,None]
for i in range(0,len(p)-1,3):
 a,b,c,d=p[i:i+4]
 poly.extend(map(tuple,S*((1-t)**3*a+3*(1-t)**2*t*b+3*(1-t)*t*t*c+t**3*d)))
mask=Image.new('L',(w,h))
ImageDraw.Draw(mask).polygon(poly,fill=255)
depth=distance_transform_edt(np.asarray(mask))/S
alpha=np.asarray(mask)/255.
y,x=np.indices((h,w),dtype=np.float32)/S
height=gaussian_filter(1-np.exp(-depth/7),20)*12
ny,nx=np.gradient(-height*S)
nz=1/np.sqrt(1+nx*nx+ny*ny)
nx*=nz;ny*=nz
f=.042+.958*(1-nz)**5
# Snell refraction through the curved face to a studio light field
k=nz/1.49-np.sqrt(1-(1-nz*nz)/1.49**2)
u=x+nx*k*(height+27);v=y+ny*k*(height+27)
rx=2*nx*nz;ry=2*ny*nz
def band(a,width):return np.exp(-.5*(a/width)**2)
def rgb(hex):return np.array(ImageColor.getrgb('#'+hex))/255.
for name,base,light,accent in [('permanent','295ac5','cbd5ff','efffff'),('fairytale','5276d9','94f5ff','ead6ff'),('evening','394e76','b6d6f1','ffe2b1'),('soviet','116466','8ae3cd','ffbc69')]:
 q=.36+.16*np.sin(v*.066+u*.012)+.09*ry+.21*(y/142)
 col=rgb(base)+(rgb(light)-rgb(base))*np.clip(q,0,1)[...,None]
 glint=band(ry+.49+.16*rx,.22)*.22+band(ry-.74,.30)*.22+band(rx+.68,.16)*.14
 col+=glint[...,None]*rgb('e8faff')
 col+=band(depth-.56,.55)[...,None]*.49
 col+=band(v-u*.28-18,7.8)[...,None]*rgb(accent)*.17
 if name=='soviet':
  for cx,cy,c in [(46,64,'ffd287'),(84,74,'ff6146'),(136,82,'ffb554'),(174,24,'ff6352'),(205,74,'ff955f')]:
   col+=band(u-cx,10)[...,None]*band(v-cy,17)[...,None]*rgb(c)*1.24
 if name=='fairytale':
  for cx,cy in [(65,44),(148,110),(191,14),(232,62)]:
   col+=(band(x-cx,1)*band(y-cy,8)+band(x-cx,7)*band(y-cy,1))[...,None]
 col=col*(1-f[...,None])+f[...,None]
 out=np.dstack((col,alpha*(.86+.14*np.minimum(1,glint+f+band(depth,2)))))
 im=Image.fromarray(np.uint8(np.clip(out,0,1)*255))
 im.save(name+'.png')
 im.resize((407,213),Image.Resampling.LANCZOS).save(name+'.webp',lossless=True)
