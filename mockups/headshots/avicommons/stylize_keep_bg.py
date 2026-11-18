import sys, numpy as np, cv2, vtracer
from PIL import Image
K=int(sys.argv[1]) if len(sys.argv)>1 else 18
for c in ["amered","bkbwar","btbwar","cerwar","comyel","magwar","prowar"]:
    rgb=np.array(Image.open(f"av/crop/{c}.png").convert("RGB"))
    sm=cv2.pyrMeanShiftFiltering(rgb,8,18)
    lab_img=cv2.cvtColor(sm,cv2.COLOR_RGB2LAB).reshape(-1,3).astype(np.float32)
    _,_,cent=cv2.kmeans(lab_img,K,None,(cv2.TERM_CRITERIA_EPS+cv2.TERM_CRITERIA_MAX_ITER,30,0.5),3,cv2.KMEANS_PP_CENTERS)
    idx=np.argmin(((lab_img[:,None,:]-cent[None])**2).sum(-1),1)
    q=cv2.cvtColor(cent[idx].reshape(600,600,3).astype(np.uint8),cv2.COLOR_LAB2RGB)
    q=cv2.medianBlur(q,5)
    Image.fromarray(q).save(f"av/crop/{c}_q.png")
    vtracer.convert_image_to_svg_py(f"av/crop/{c}_q.png",f"av/crop/{c}_bg.svg",colormode="color",hierarchical="stacked",mode="spline",filter_speckle=16,color_precision=6,layer_difference=12,corner_threshold=60,length_threshold=6.0,splice_threshold=45,path_precision=2)
    svg=open(f"av/crop/{c}_bg.svg").read()
    overlay=('<defs><radialGradient id="v" cx="0.5" cy="0.45" r="0.62"><stop offset="0.55" stop-color="#fafafa" stop-opacity="0"/>'
             '<stop offset="1" stop-color="#fafafa" stop-opacity="1"/></radialGradient></defs><rect width="600" height="600" fill="url(#v)"/>')
    open(f"av/crop/{c}_bg.svg","w").write(svg.replace("</svg>",overlay+"</svg>"))
