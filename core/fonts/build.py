from fontTools.ttLib import TTFont
from fontTools import subset
from fontTools.pens.cu2quPen import Cu2QuPen
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import newTable
import os,glob
L='/usr/share/fonts/truetype/liberation/';X='/usr/share/fonts/truetype/crosextra/';G='/tmp/fx/usr/share/texmf/fonts/opentype/public/tex-gyre/';D='/usr/share/fonts/truetype/dejavu/';O='/tmp/fx/usr/share/fonts/truetype/osifont/'
S={'sans':'LiberationSans','narrow':'LiberationSansNarrow','serif':'LiberationSerif','mono':'LiberationMono'}
src={}
for k,n in S.items():
    for s,f in (('','Regular'),('-b','Bold'),('-i','Italic'),('-bi','BoldItalic')): src[k+s]=L+f'{n}-{f}.ttf'
for s,f in (('','Regular'),('-b','Bold'),('-i','Italic'),('-bi','BoldItalic')): src['carlito'+s]=X+f'Carlito-{f}.ttf'; src['caladea'+s]=X+f'Caladea-{f}.ttf'
for s,f in (('','regular'),('-b','bold'),('-i','italic'),('-bi','bolditalic')): src['gothic'+s]=G+f'texgyreadventor-{f}.otf'
src['wide']=D+'DejaVuSans.ttf'; src['wide-b']=D+'DejaVuSans-Bold.ttf'; src['iso']=O+'osifont.ttf'; src['iso-i']=O+'osifont-italic.ttf'
U=list(range(0x20,0x7f))+list(range(0xa0,0x180))+[0x18f,0x192,0x218,0x219,0x21a,0x21b,0x2c6,0x2c7]+list(range(0x2d8,0x2de))+list(range(0x391,0x3ca))+[0x1e9e]+list(range(0x2010,0x2027))+[0x2030,0x2032,0x2033,0x2039,0x203a,0x2044]+list(range(0x2070,0x208f))+[0x20ac,0x2105,0x2116,0x2122,0x2126]+list(range(0x2150,0x215f))+list(range(0x2190,0x2196))+[0x2202,0x2205,0x2206,0x220f,0x2211,0x2212,0x221a,0x221e,0x2220,0x2229,0x222b,0x2248,0x2260,0x2264,0x2265,0x2300,0x25a0,0x25a1,0x25b2,0x25b3,0x25cb,0x25cf,0x25ca,0x2713]
out='/home/claude/cadipad/web/fonts'; os.makedirs(out,exist_ok=True)
for f in glob.glob(out+'/*'): os.remove(f)
tot=0
for k,p in src.items():
    if not os.path.exists(p): print('CHYBI',p); continue
    f=TTFont(p); o=subset.Options(); o.layout_features=[]; o.hinting=False; o.name_IDs=['*']; o.notdef_outline=True; o.drop_tables+=['GSUB','GPOS','GDEF','kern','FFTM','DSIG']
    s=subset.Subsetter(o); s.populate(unicodes=U); s.subset(f)
    if 'CFF ' in f:
        gs=f.getGlyphSet(); order=f.getGlyphOrder(); gl={}
        for g in order:
            pen=TTGlyphPen(gs); gs[g].draw(Cu2QuPen(pen,1.0,reverse_direction=True)); gl[g]=pen.glyph()
        f['loca']=newTable('loca'); t=f['glyf']=newTable('glyf'); t.glyphOrder=order; t.glyphs=gl
        for g in order: gl[g].recalcBounds(t)
        for g,(a,_) in list(f['hmtx'].metrics.items()): f['hmtx'].metrics[g]=(a,getattr(gl[g],'xMin',0) or 0)
        m=f['maxp']; m.tableVersion=0x00010000
        for a,v in dict(maxZones=1,maxTwilightPoints=0,maxStorage=0,maxFunctionDefs=0,maxInstructionDefs=0,maxStackElements=0,maxSizeOfInstructions=0,maxComponentElements=0,maxPoints=0,maxContours=0,maxCompositePoints=0,maxCompositeContours=0,maxComponentDepth=0).items(): setattr(m,a,v)
        del f['CFF ']; f.sfntVersion='\0\1\0\0'; f['post'].formatType=3.0
    fam='CADiPad '+k.split('-')[0].capitalize()
    for r in f['name'].names:
        if r.nameID in(1,16): r.string=fam
        elif r.nameID in(3,4): r.string=fam+' '+k
        elif r.nameID==6: r.string='CADiPad-'+k
    f.save(f'{out}/{k}.ttf'); n=os.path.getsize(f'{out}/{k}.ttf'); tot+=n
    c=TTFont(f'{out}/{k}.ttf').getBestCmap(); miss=[ch for ch in 'ěščřžýáíéůúťďňĚŠČŘŽÝÁÍÉŮÚŤĎŇ²³°±–„“ø' if ord(ch) not in c]
    print(k,n,'chybi '+''.join(miss) if miss else 'ok')
print(tot)
