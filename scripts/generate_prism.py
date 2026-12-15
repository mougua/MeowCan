"""Generate the original PRISM skin. Python 3 + Pillow, no source artwork.
Run from any directory. --preview writes an optional composite to an explicit path.
"""
from pathlib import Path
from math import cos, sin, pi, exp
import argparse
import random
from PIL import Image, ImageDraw, ImageFilter, ImageColor

OUT = Path(__file__).resolve().parents[1] / 'web/public/assets/prism'
OUT.mkdir(parents=True, exist_ok=True)
S = 4
C = '#4ffaff'
P = '#ff57c9'
W = '#e8ffff'
V = '#8c73ff'
D = '#080e23'
palette = ['#ff55bb','#55cfff','#ff967b','#42ffe0','#7bffb6','#f5ed79','#528dff','#ff77a7',
           '#ae85ff','#fe5c87','#89fcff','#fff19b','#92adff','#f888ff','#86ffdb','#ffffff']
lanes = [3,8,1,0,1,8,3]


def mix(c, b, f, a=255):
    return tuple(round(u+(v-u)*f) for u,v in zip(ImageColor.getrgb(c),ImageColor.getrgb(b)))+(a,)


def canvas(w,h):
    return Image.new('RGBA',(w*S,h*S))


def poly(im,c,*p):
    ImageDraw.Draw(im).polygon([(round(x*S),round(y*S)) for x,y in p],fill=c)


def line(im,c,w,*p):
    ImageDraw.Draw(im).line([(round(x*S),round(y*S)) for x,y in p],fill=c,width=max(1,round(w*S)),joint='curve')


def slab(im,x,y,w,h,b,c):
    poly(im,c,(x+b,y),(x+w-b,y),(x+w,y+b),(x+w,y+h-b),(x+w-b,y+h),(x+b,y+h),(x,y+h-b),(x,y+b))


def gem(im,x,y,r,h,c):
    poly(im,c,(x-r,y),(x,y-h),(x+r,y),(x,y+h))
    poly(im,W,(x-r,y),(x,y-h),(x,y))
    poly(im,mix(c,D,.36),(x-r,y),(x,y),(x,y+h))
    poly(im,mix(c,W,.4),(x,y),(x+r,y),(x,y+h))


def done(im):
    return im.resize(tuple(n//S for n in im.size), Image.Resampling.LANCZOS)


def save(name,im):
    im.save(OUT/(name+'.png'))


def bloom(im,r=2):
    return Image.alpha_composite(im.filter(ImageFilter.GaussianBlur(r*S)),im)


def rail():
    a=canvas(198,380)
    for y in range(380):
        f=exp(-((333-y)/48)**2)
        line(a,(7,12+int(10*f),32+int(20*f),226),1,(0,y+.5),(198,y+.5))
    overlay=canvas(198,380)
    for i,k in enumerate(lanes):
        x=i*28
        c=palette[k]
        for y in range(380):
            f=exp(-((337-y)/32)**2)
            alpha=5+int(32*f)+(9 if i%2 else 0)
            line(overlay,mix(c,c,0,alpha),1,(x,y+.5),(x+28,y+.5))
        line(overlay,'#94cbff52',.65,(x+.25,0),(x+.25,356))
        line(overlay,c,1,(x+3,45),(x+25,45))
        for y in range(64,331,32):
            line(overlay,'#9cdcff77',.6,(x,y),(x+2,y))
        for y in [314,320]:
            line(overlay,mix(c,c,0,96),.8,(x+9,y),(x+14,y+2),(x+19,y))
    line(overlay,'#94cbff52',.65,(196,0),(196,356))
    save('play_area',done(Image.alpha_composite(a,overlay)))
    back=canvas(235,354)
    for x in (0,214):
        slab(back,x,0,21,340,5,D)
    save('canback',done(back))


def cabinet():
    im=canvas(255,450)
    # Planed aluminium casing, opposite dichroic reflections on each side.
    for flip,c in enumerate([C,V]):
        a=canvas(255,450)
        poly(a,'#040817',(2,32),(28,6),(31,6),(31,382),(60,424),(60,440),(8,416),(8,361),(2,347))
        poly(a,'#264774',(3,34),(29,8),(29,404),(10,389),(10,359),(3,347))
        poly(a,'#0b1737',(5,36),(27,14),(27,399),(12,387),(12,357),(5,345))
        poly(a,'#456096',(5,36),(26,15),(12,77),(5,84))
        poly(a,'#253158',(6,86),(24,64),(17,293),(6,320))
        poly(a,'#09112b',(11,91),(23,70),(22,267),(11,301))
        line(a,c,1.25,(4,79),(4,35),(25,14))
        line(a,'#acdaff',.65,(11,151),(11,90),(21,73))
        line(a,'#6a81af',.7,(24,80),(24,324),(15,348))
        for i in range(32):
            y=99+i*5
            line(a,c if i%8==0 else '#365386',.65,(14,y),(20 if i%8==0 else 17,y))
        for i in range(9):
            y=270+i*7
            poly(a,mix(c,V,i/10),(11,y),(20,y-8),(20,y-4),(11,y+4))
        poly(a,'#4e67a0',(6,327),(23,313),(6,346))
        line(a,c,1.25,(29,66),(29,373),(21,381))
        for y in [52,351,372]:
            gem(a,16,y,4,5,c)
        if flip:
            a=a.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        im.alpha_composite(a)
    # Keep the playfield open from stage y=123. Key bed follows the hit arc.
    slab(im,16,3,227,79,17,'#648cbe')
    slab(im,17,4,225,77,17,D)
    slab(im,22,9,215,67,14,'#1b3155')
    slab(im,24,11,211,63,13,'#090f27')
    for j,c in enumerate([C,P]):
        a=canvas(255,450)
        line(a,c,1.25,(10,51),(10,30),(32,8),(87,8),(94,15))
        poly(a,'#203762',(23,66),(52,66),(72,76),(29,76))
        for i in range(6):
            x=35+i*4.5
            line(a,mix(c,V,i/6),2,(x,61),(x+6,54))
        line(a,c,.9,(32,78),(94,78),(99,73))
        if j:
            a=a.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        im.alpha_composite(a)
    # A cut crystal mark with cat-ear silhouette and a custom stroked wordmark.
    poly(im,C,(40,26),(53,34),(66,26),(63,43),(53,50),(43,43))
    poly(im,W,(40,26),(53,34),(45,38))
    poly(im,V,(66,26),(53,34),(60,39),(63,43))
    poly(im,'#225dba',(45,38),(53,34),(60,39),(53,50))
    gem(im,53,40,4,6,W)
    letters=[[(0,21),(0,0),(16,0),(19,3),(19,9),(16,12),(0,12)],
             [(0,21),(0,0),(16,0),(19,3),(19,9),(16,12),(0,12)],
             [(7,0),(7,21)],
             [(19,0),(3,0),(0,3),(0,8),(3,10),(16,10),(19,13),(19,18),(16,21),(0,21)],
             [(0,21),(0,0),(3,0),(11,12),(19,0),(22,0),(22,21)]]
    for j,(x,pts) in enumerate(zip([81,109,134,155,183],letters)):
        for delta,col in [(1.6,'#3471b6'),(0,W)]:
            line(im,col,3.3,*[(x+u-v*.17,29+v+delta) for u,v in pts])
            if j==1:
                line(im,col,3.3,(x+9,41+delta),(x+16,51+delta))
    for i in range(31):
        h=2+abs(sin(i*.87))*4
        x=75+i*3.6
        line(im,mix(C,P,i/30),1.8,(x,63-h*.5),(x,63+h*.5))
    poly(im,D,(17,379),(238,379),(238,412),(204,435),(165,449),(96,449),(54,435),(17,412))
    for flip,c in enumerate([C,P]):
        a=canvas(255,450)
        poly(a,'#2d4c7b',(12,393),(28,391),(29,418),(86,439),(105,447),(58,437),(12,416))
        line(a,c,1.25,(14,399),(14,413),(58,434),(94,444))
        line(a,'#80abdf',.8,(23,404),(23,413),(67,431))
        if flip:
            a=a.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
        im.alpha_composite(a)
    save('can',done(im))



def keys():
    for state,c in [('normal',C),('base',V),('put',C),('death',P)]:
        im=canvas(28,40)
        down=state=='put'
        t=3 if down else 0
        slab(im,.5,.5,27,39,5,'#04091c')
        slab(im,1,1+t,26,37-t,4,c if down else '#496690')
        slab(im,2,2+t,24,35-t,3,'#124574' if down else '#101e40')
        slab(im,2,2+t,24,29-t,3,'#1668ac' if down else '#233a62')
        poly(im,'#3598b6' if down else '#344e77',(3,5+t),(6,2+t),(22,2+t),(25,5+t),(25,9+t),(3,15+t))
        line(im,W if down else c,1.5,(3,9+t),(3,6+t),(6,3+t),(22,3+t),(25,6+t),(25,9+t))
        line(im,c,1,(5,29),(23,29))
        line(im,W if down else c,1.2,(9,34),(19,34))
        if down:
            line(im,W,1,(1,12),(1,26))
            line(im,W,1,(26,12),(26,26))
        save('key_'+state,done(im))
    for j in range(2):
        im=canvas(216,9)
        slab(im,0,0,216,9,4,'#133061')
        for i,k in enumerate(lanes):
            x=9+28*i
            c=palette[k]
            line(im,c,3,(x,4),(x+28,4))
            line(im,W,1.25,(x,4),(x+28,4))
            gem(im,x+14,4,5 if j else 3,4,c)
        for x in (5,211):
            gem(im,x,4,4,4,W)
        save('hitbar'+str(j),done(im))


def notes():
    for j in range(2):
        base=canvas(26,8)
        slab(base,.5,0,25,7.7,2,'#3063cc')
        line(base,C,1,(3,7),(23,7))
        base=done(base)
        save('note_base'+str(j),base)
        skins=Image.new('RGBA',(416,8))
        composed=skins.copy()
        for i,c in enumerate(palette):
            im=canvas(26,8)
            slab(im,1,.25,24,6.5,2,c)
            poly(im,mix(c,D,.35),(1,4),(7,3),(20,3),(25,4),(22,6.5),(4,6.5))
            poly(im,mix(c,W,.65),(1,3),(4,.5),(22,.5),(24,3),(17,2),(8,3.5))
            line(im,W,1,(4,1),(22,1))
            if j:
                gem(im,13,3.6,5,3.4,c)
                line(im,W,.8,(3,2),(6,5),(8,5))
                line(im,W,.8,(23,2),(20,5),(18,5))
            else:
                line(im,W,1,(6,4),(20,4))
            skins.alpha_composite(done(im),(i*26,0))
            composed.alpha_composite(base,(i*26,0))
        save('note_skin'+str(j),skins)
        save('note_composed'+str(j),Image.alpha_composite(composed,skins))
    atlas=Image.new('RGBA',(72,192))
    for i,c in enumerate(palette):
        im=canvas(24,12)
        slab(im,0,0,24,12,4,mix(c,D,.26))
        slab(im,1,1,22,10,3,c)
        gem(im,12,5.8,8,5.5,c)
        line(im,W,1.5,(2,4),(5,1.5),(19,1.5),(22,4))
        line(im,W,1,(3,9),(5,10.5),(19,10.5),(21,9))
        head=done(im)
        # The renderer samples this exact scanline and stretches it between caps.
        for x in range(24):
            d=min(x,23-x)
            px={0:(0,0,0,0),1:mix(c,D,.25),2:mix(c,W,.75),3:mix(c,W,.25),
                4:mix(c,D,.15),10:mix(c,W,.3,190),11:mix(c,W,.48,200)}
            head.putpixel((x,6),px.get(d,mix(c,D,.18,145)))
        for x in (0,24,48):
            atlas.alpha_composite(head,(x,i*12))
    save('longnote',atlas)


def digits():
    # Slanted split segments, cut ends, cool front and pink rebound edge.
    atlas=Image.new('RGBA',(520,70))
    for i,ids in enumerate(['abcdef','bc','abged','abgcd','fgbc','afgcd','afgecd','abc','abcdefg','abcdfg']):
        im=canvas(52,70)
        def segment(x,y,u,v,w,c):
            path=[(x,y),(x+w/2,y-w/2),(u-w/2,v-w/2),(u,v),(u-w/2,v+w/2),(x+w/2,y+w/2)]
            if x==u:
                path=[(x,y),(x+w/2,y+w/2),(u+w/2,v-w/2),(u,v),(u-w/2,v-w/2),(x-w/2,y+w/2)]
            poly(im,c,*[(a+(35-b)*.12,b) for a,b in path])
        pos=[(11,10,41,10),(41,10,41,35),(41,35,41,60),(11,60,41,60),
             (11,35,11,60),(11,10,11,35),(11,35,41,35)]
        for w,dy,c in [(13,1,D),(10,2,V),(8,0,C),(6,-1,W)]:
            for k in ids:
                x,y,u,v=pos[ord(k)-97]
                segment(x,y+dy,u,v+dy,w,c)
        atlas.alpha_composite(done(im),(i*52,0))
    save('combo_font',atlas)


def effects():
    for tier,c in enumerate([C,'#46ffad','#83aaff','#bd77ff',P,'#ff9854','#fff2a5',C]):
        hold=tier==7
        n=80 if hold else 98
        atlas=Image.new('RGBA',(n*10,n))
        mid=n/2
        for f in range(10):
            im=canvas(n,n)
            t=f/10
            fade=1 if hold else (1-t)**.8
            r=16+3*sin(2*pi*t) if hold else 7+37*(1-(1-t)**2)
            def point(a,d,ratio=.72):
                return mid+cos(a)*d,mid+sin(a)*d*ratio
            rng=random.Random(713+tier)
            for j in range(6+tier):
                a=2*pi*j/(tier+6)+t*.84
                line(im,mix(c,W,j%2*.5,round(215*fade)),1.25,
                     *[point(a+k*3.9/(6+tier)/9,r) for k in range(10)])
            for j in range(14+tier):
                a=rng.random()*2*pi
                q=(t+rng.random())%1 if hold else t
                d=(6+q*28 if hold else (10+35*q**.65)*rng.uniform(.5,1))
                x,y=point(a,d,.93)
                size=(1-q)**.7*rng.uniform(.8,3.6)
                col=mix(c,W,rng.random(),round(255*(1-q)))
                poly(im,col,(x,y),point(a-.08,d-size*2,.93),point(a+.07,d-size*3,.93))
                if j%4==0:
                    line(im,col,.7,(x-size,y),(x+size,y))
                    line(im,col,.7,(x,y-size*1.5),(x,y+size*1.5))
            b=13+3*sin(t*2*pi) if hold else 26*fade
            for j in range(4):
                a=j*pi/2
                poly(im,mix(c,W,.3,round(255*fade)),point(a,b*1.5),point(a+1.57,b*.18),point(a-1.57,b*.18))
            gem(im,mid,mid,b*.53,b*.42,W)
            im=bloom(im,2)
            glow=canvas(n,n)
            ImageDraw.Draw(glow).ellipse(tuple((mid+k*b*.57)*S for k in [-1,-1,1,1]),fill=c)
            im=Image.alpha_composite(glow.filter(ImageFilter.GaussianBlur(6*S)),im)
            atlas.alpha_composite(done(im),(n*f,0))
        save('hitani_longnote0_0' if hold else 'hitani0_'+str(tier),atlas)


def preview(dest):
    def read(name):
        return Image.open(OUT/(name+'.png'))
    im=Image.new('RGBA',(280,510),'#101435')
    for name,x,y in [('canback',22,117),('play_area',40,77),('hitbar1',31,407),('can',9,34)]:
        im.alpha_composite(read(name),(x,y))
    for i,y in enumerate([412,424,433,437,433,424,412]):
        x=40+i*28
        im.alpha_composite(read('key_put' if i==2 else 'key_normal'),(x,y))
        u=lanes[i]*26
        im.alpha_composite(read('note_composed1').crop((u,0,u+26,8)),(x+1,248+i*19))
    im.alpha_composite(read('hitani0_0').crop((196,0,294,98)),(61,362))
    im.alpha_composite(read('combo_font').crop((104,0,208,70)),(87,153))
    im.resize((560,1020)).save(dest)


if __name__ == '__main__':
    parser=argparse.ArgumentParser()
    parser.add_argument('--preview')
    args=parser.parse_args()
    rail()
    cabinet()
    keys()
    notes()
    digits()
    effects()
    if args.preview:
        preview(args.preview)
