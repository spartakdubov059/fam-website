"""Reproducible material study from Figma 4:7. Not an approved master."""
import numpy as np,re
from PIL import Image,ImageColor
from scipy.ndimage import distance_transform_edt,gaussian_filter
from pathlib import Path
src=Path('figma.svg').read_text()
path=src.splitlines()[1]
Path('volna-trace.svg').write_text(src.splitlines()[0]+'<title>Волна · производная Figma 4:7, не оригинал</title>'+path+'</svg>')
p=np.array(list(map(float,re.findall(r'[0-9.]+',path.split('"')[1])))).reshape(-1,2)
S=8
h,w=136*S,244*S
mask=np.ones((h,w),bool)
t=np.linspace(0,1,4001)[:,None]
for i in range(0,12,3):
 a,b,c,d=p[i:i+4]
 x,y=np.rint(S*((1-t)**3*a+3*(1-t)**2*t*b+3*(1-t)*t*t*c+t**3*d)).astype(int).T
 mask[y,x]=0
r=distance_transform_edt(mask)/S
alpha=np.clip((18.5-r)*S+.5,0,1)
y,x=np.indices((h,w),dtype=np.float32)/S
height=gaussian_filter(np.sqrt(np.maximum(0,1-(r/18.55)**2))*12,3)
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
for name,base,light,accent in [('permanent','2361ad','a4e7fd','efffff'),('fairytale','5276d9','94f5ff','ead6ff'),('evening','394e76','b6d6f1','ffe2b1'),('soviet','116466','8ae3cd','ffbc69')]:
 q=.45+.3*np.sin(v*.059+u*.026)+.2*ry
 col=rgb(base)+(rgb(light)-rgb(base))*np.clip(q,0,1)[...,None]
 glint=band(ry+.57+.16*rx,.095)*.8+band(ry-.74,.12)*.41+band(rx+.68,.09)*.15
 col+=glint[...,None]*rgb('e8faff')
 col+=band(r-17.5,.64)[...,None]*.49
 col+=band(v-u*.28-18,3.8)[...,None]*rgb(accent)*.33
 if name=='soviet':
  for cx,cy,c in [(46,64,'ffd287'),(84,74,'ff6146'),(136,82,'ffb554'),(174,24,'ff6352'),(205,74,'ff955f')]:
   col+=band(u-cx,10)[...,None]*band(v-cy,17)[...,None]*rgb(c)*1.24
 if name=='fairytale':
  for cx,cy in [(58,40),(129,93),(172,13),(205,71)]:
   col+=(band(x-cx,1)*band(y-cy,8)+band(x-cx,7)*band(y-cy,1))[...,None]
 col=col*(1-f[...,None])+f[...,None]
 out=np.dstack((col,alpha*(.89+.11*glint)))
 im=Image.fromarray(np.uint8(np.clip(out,0,1)*255))
 im.save(name+'.png')
 im.resize((366,204),Image.Resampling.LANCZOS).save(name+'.webp',lossless=True)
