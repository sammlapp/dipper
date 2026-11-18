import sys, numpy as np, cv2, vtracer
from PIL import Image
K=int(sys.argv[1]) if len(sys.argv)>1 else 12
for c in ["amered","bkbwar","btbwar","cerwar","comyel","magwar","prowar"]:
    rgb=np.array(Image.open(f"av/crop/{c}.png").convert("RGB"))
    m=np.array(Image.open(f"av/crop/{c}_mask.png"))>127
    m=cv2.erode(m.astype(np.uint8),np.ones((5,5),np.uint8)).astype(bool)
    sm=cv2.pyrMeanShiftFiltering(rgb,8,18)
    # k-means in Lab on foreground pixels
    lab_img=cv2.cvtColor(sm,cv2.COLOR_RGB2LAB).reshape(-1,3).astype(np.float32)
    fg=lab_img[m.reshape(-1)]
    _,_,cent=cv2.kmeans(fg,K,None,(cv2.TERM_CRITERIA_EPS+cv2.TERM_CRITERIA_MAX_ITER,30,0.5),3,cv2.KMEANS_PP_CENTERS)
    idx=np.argmin(((lab_img[:,None,:]-cent[None])**2).sum(-1),1)
    q=cv2.cvtColor(cent[idx].reshape(600,600,3).astype(np.uint8),cv2.COLOR_LAB2RGB)
    q=cv2.medianBlur(q,5)
    out=np.full_like(q,250); out[m]=q[m]
    Image.fromarray(out).save(f"av/crop/{c}_q.png")
    vtracer.convert_image_to_svg_py(f"av/crop/{c}_q.png",f"av/crop/{c}.svg",colormode="color",hierarchical="stacked",mode="spline",filter_speckle=16,color_precision=6,layer_difference=12,corner_threshold=60,length_threshold=6.0,splice_threshold=45,path_precision=2)
    svg=open(f"av/crop/{c}.svg").read()
    overlay=('<defs><linearGradient id="f" x1="0" y1="0" x2="0" y2="1"><stop offset="0.7" stop-color="#fafafa" stop-opacity="0"/>'
             '<stop offset="1" stop-color="#fafafa" stop-opacity="1"/></linearGradient></defs><rect width="600" height="600" fill="url(#f)"/>')
    open(f"av/crop/{c}.svg","w").write(svg.replace("</svg>",overlay+"</svg>"))
