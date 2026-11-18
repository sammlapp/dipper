import numpy as np
from PIL import Image
from rembg import remove, new_session
s=new_session("sam")
cs=["amered","bkbwar","btbwar","cerwar","comyel","magwar","prowar"]
# prompt points in 600px crop coords: head, lower body (throat/breast), background corner
pts=[[200,330],[320,360],[150,520],[560,570],[580,420],[570,90]]; lab=[1,1,1,0,0,0]
for c in cs:
    im=Image.open(f"av/crop/{c}.png").convert("RGB")
    out=remove(im,session=s,sam_prompt=[{'type':'point','label':l,'data':p} for p,l in zip(pts,lab)],only_mask=True)
    out.save(f"av/crop/{c}_sam.png"); print(c)
