from PIL import Image
from rembg import remove, new_session
# square boxes in 300px-thumbnail coords of the 900x675 source (x0,y0,size)
BOX={"amered":(180,25,110),"bkbwar":(180,30,110),"btbwar":(190,10,100),"cerwar":(195,40,100),
"comyel":(185,15,110),"magwar":(195,20,100),"prowar":(190,5,100)}
s=new_session("isnet-general-use")
for c,(x,y,w) in BOX.items():
    im=Image.open(f"av/src/{c}.jpg").convert("RGB").crop((x*3,y*3,(x+w)*3,(y+w)*3)).resize((600,600),Image.LANCZOS)
    im.save(f"av/crop/{c}.png")
    remove(im,session=s).save(f"av/crop/{c}_cut.png")
    print(c)
