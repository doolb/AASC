// 水晶灯用同一套枝形曲线、棱镜和烛芯构成。只有三个宽范围光源参与 PMX 照明。
const brass = 0xcb884a;
const patina = 0x7f4628;
const gilt = 0xffcf91;
const warm = 0xffd094;

function chandelier(kit, at, size, count) {
    const { T, root, group, TAU, rod, tube, cylinder, ring, orb, lathe, solid, glow } = kit;
    const lamp = group(root,'GreenhouseChandelier',at);
    const crystal = new T.OctahedronGeometry(1);
    crystal.name = 'GreenhousePrisms';
    const chain = new T.SphereGeometry(1,7,4);
    rod(lamp,[0,.29*size,0],[0,3.57-at[1],0],.008,patina,'bronze');
    for (let j=0; j<(3.51-at[1]-.29*size)/.066; ++j) {
        ring(lamp,[0,.33*size+j*.066,0],.022,.004,brass,'brass',false,12);
    }
    lathe(lamp,[0,0,0],[[.008,-.156],[.065,-.125],[.03,-.088],[.097,-.064],[.047,.012],[.03,.168],
        [.06,.21],[.016,.26],[.038,.283],[.017,.31]].map(([r,y])=>[r*size,y*size]),0xca8655,'brass');
    for (const [y,radius] of [[-.107,.068],[-.064,.096],[.09,.052],[.191,.075],[.267,.055]]) {
        ring(lamp,[0,y*size,0],radius*size,.009*size,gilt,'gilt',true,24);
    }
    for (let i=0; i<count; ++i) {
        const a = TAU*i/count;
        const branch = group(lamp,'',[0,0,0],a);
        const height = i%2 ? .091 : .038;
        const radius = i%2 ? .299 : .369;
        const position = (r,y,z = 0) => [r*size,y*size,z*size];
        const scroll = [[0,-.059],[.128,-.021],[.196,.012],[radius-.065,-.054],[radius,-.048],[radius+.03,.009],[radius,height]];
        tube(branch,scroll.map(([x,y])=>position(x,y)),.011*size,brass,'brass',20);
        tube(branch,[[0,.26],[.074,.165],[.118,.152],[.109,.196],[.084,.176]].map(([x,y])=>position(x,y)),
            .006*size,gilt,'gilt',15);
        // 一条从顶环垂下的珠链和一条连接烛托的弧形链。曲线按珠串自身的弧长分段。
        const a2=TAU/count;
        const points = [];
        for (let j=0; j<=12; ++j) {
            const u = j/12;
            const r = .032+.253*u;
            const y = .264-.219*u-.09*Math.sin(Math.PI*u);
            const bead = position(r,y);
            solid(branch,chain,0xffdbc1,bead,[.009*size,.012*size,.009*size],undefined,'crystal');
            const rr = radius + (i%2 ? .065 : -.065)*u;
            const p = position(rr*Math.cos(u*a2),-.082-.086*Math.sin(Math.PI*u),-rr*Math.sin(u*a2));
            points.push(p);
            if (j%2===0) solid(branch,chain,0xffe6ca,p,[.009*size,.012*size,.009*size],undefined,'crystal');
            if (j===6 || j===0) {
                rod(branch,p,[p[0],p[1]-.026*size,p[2]],.0026*size,brass,'brass',5);
                solid(branch,crystal,0xffe7d2,[p[0],p[1]-.065*size,p[2]],
                    [.016*size,.044*size,.016*size],undefined,'crystal');
            }
        }
        tube(branch,points,.0034*size,brass,'brass',12,false,4);
        cylinder(branch,position(radius,height),.043*size,.023*size,.045*size,brass,'brass');
        ring(branch,position(radius,height+.019),.044*size,.006*size,gilt,'gilt',true,14);
        cylinder(branch,position(radius,height+.066),.013*size,.015*size,.085*size,0xffe4c2,'wax',9);
        const wick = position(radius,height+.129);
        solid(branch,crystal,0xfff2c4,wick,[.016*size,.042*size,.016*size],undefined,'flame');
        glow(branch,wick,.17*size,0xffaa42,1.5);
        orb(branch,position(radius,height+.128),[.011*size,.021*size,.011*size],0xfff7d8,'flame');
    }
    solid(lamp,crystal,0xffebce,[0,-.201*size,0],[.042*size,.071*size,.042*size],undefined,'crystal');
    glow(lamp,[0,.02,.11*size],.92*size,0xff9f48,.96);
}

function wallLights(kit, hall) {
    const { group, rod, lathe, tube, orb, ring, glow } = kit;
    const { halfWidth, back, bay } = kit.gallery;
    for (const sign of [-1,1]) for (let i=1; i<4; i++) {
        const lamp = group(hall,'GreenhouseSconce',[sign*(halfWidth-.11),1.56,back+bay*i],-sign*Math.PI/2);
        orb(lamp,[0,0,0],[.079,.118,.038],patina,'bronze');
        ring(lamp,[0,0,.027],.065,.009,gilt,'gilt',false,18);
        tube(lamp,[[0,0,.015],[0,-.057,.081],[0,-.052,.157],[0,.05,.193]],.015,brass,'brass',15);
        rod(lamp,[0,.015,.19],[0,.06,.19],.034,brass,'brass');
        lathe(lamp,[0,.048,.19],[[.036,0],[.059,.035],[.061,.068],[.036,.116],[.032,.157]],warm,'bulb',12);
        ring(lamp,[0,.205,.19],.033,.004,brass,'brass',true,18);
        orb(lamp,[0,.112,.193],[.068,.069,.064],0xffe4a4,'bulb');
        glow(lamp,[0,.126,.213],.36,0xff9d3a,1.28);
    }
}

function sideTable(kit) {
    const { root, group, box, rod, tube, cylinder, orb, lathe, ring, glow } = kit;
    const table = group(root,'GreenhouseSideTable',[2.286,0,.636],.22);
    const walnut = 0x663624;
    box(table,[0,.585,0],[.565,.048,.352],walnut,'wood');
    box(table,[0,.611,0],[.578,.015,.36],0xd9b491,'marble');
    box(table,[0,.153,0],[.47,.023,.315],0x7e452c,'wood');
    for (const sign of [-1,1]) {
        for (const z of [-.138,.138]) {
            const x = .211*sign;
            tube(table,[[x,.56,z],[x+.039*sign,.512,z],[x+.043*sign,.47,z],[x,.366,z],[x,.101,z],
                [x+.01*sign,.044,z]],.021,walnut,'wood',18);
            orb(table,[x+.014*sign,.026,z],[.028,.026,.023],patina,'bronze');
            cylinder(table,[x,.142,z],.026,.03,.03,brass,'brass');
            for (let k=0; k<4; ++k) {
                const p=k*.049*sign;
                tube(table,[[p,.562,z],[p+.018*sign,.52,z],[p+.03*sign,.517,z],[p+.049*sign,.563,z]],.0115,walnut,'wood',9);
            }
        }
        rod(table,[-.26,.553,sign*.158],[.26,.553,sign*.158],.006,brass,'brass');
    }
    // 桌面马灯、精油瓶与软蜡烛。低处暖光在盐浴石和瓶口形成独立亮点。
    const lantern = group(table,'GreenhouseLantern',[.14,.62,-.039]);
    lathe(lantern,[0,0,0],[[.061,0],[.068,.026],[.041,.069],[.05,.079]],patina,'bronze');
    lathe(lantern,[0,.172,0],[[.069,0],[.048,.035],[.045,.067],[.03,.086]],walnut,'bronze');
    ring(lantern,[0,.264,0],.033,.005,brass,'brass',false);
    orb(lantern,[0,.116,0],[.059,.071,.059],0xffd398,'bulb');
    for (const sign of [-1,1]) {
        tube(lantern,[[sign*.039,.018,0],[sign*.076,.085,0],[sign*.064,.164,0],[sign*.037,.22,0]],.007,patina,'bronze',13);
    }
    glow(lantern,[0,.119,.064],.28,0xff9028,1.42);
    const candle = (x,y,z,h) => {
        cylinder(table,[x,y+h/2,z],.033,.038,h,0xffdfa3,'wax');
        ring(table,[x,y+.013,z],.039,.005,brass,'brass');
        orb(table,[x,y+h+.019,z],[.009,.024,.009],0xffe299,'flame');
        glow(table,[x,y+h+.018,z],.155,0xff9422,1.45);
    };
    candle(-.196,.617,.045,.097);
    candle(-.141,.617,-.061,.134);
    candle(-.379,.007,.122,.106);
    candle(-.329,.007,-.004,.159);
    candle(-.282,.007,.134,.079);
    for (const [x,y,z,tint] of [[.129,.17,.063,0xb99964],[.021,.17,.023,0x72958f],[.114,.01,.25,0x9e5131],[-.09,.01,.252,0xabb29e]]) {
        lathe(table,[x,y,z],[[.043,0],[.044,.079],[.021,.094],[.019,.116]],tint,'glaze',14);
        cylinder(table,[x,y+.126,z],.022,.022,.024,gilt,'gilt');
    }
    for (let i=0;i<3;++i) box(table,[-.102,.198+.052*i,0],[.149,.046,.191],0xdca491,'cotton');
    cylinder(table,[-.037,.629,.08],.078,.054,.026,0xfae7d2,'porcelain');
    orb(table,[-.038,.665,.08],[.067,.032,.036],0xefca91,'wax');
}

export function buildLights(kit, hall) {
    chandelier(kit,[.885,2.497,-1.73],1,10);
    chandelier(kit,[.012,2.041,-3.76],.86,8);
    wallLights(kit,hall);
    sideTable(kit);
    const { T, root } = kit;
    const lights = [];
    // 暖顶光配清冷青蓝下反射，拉开受光面与阴影面的冷暖层次，同时维持前景总照度基准。
    const ambient = new T.HemisphereLight(0xfff1dc,0x6ea6b5,.74);
    ambient.position.set(0,5,0);
    ambient.name = 'RainyGreenhouseSkyLight';
    root.add(ambient);
    // 复用三盏局部点光：吊灯采用金琥珀暖光，右下边几提灯与蜡烛组强化暖橙溢光。
    for (const [x,y,z,power,reach,tint] of [
        [.88,2.42,-1.73,2.05,4.4,0xffb662],
        [.012,2.04,-3.76,1.55,3.9,0xffb86a],
        [2.32,.72,.56,1.18,2.45,0xff9536]
    ]) {
        const point = new T.PointLight(tint,power,reach,2);
        point.position.set(x,y,z);
        root.add(point);
        lights.push({light:point,intensity:power,distance:reach});
    }
    // 入口上方的漫射窗光。宽半影覆盖人物与缸沿，灯位固定在建筑上，不随镜头移动。
    // 沿用两盏方向光的投影，不再为这束反射光分配阴影贴图。
    const daylight = new T.SpotLight(0xfff1e4, 6.2, 6.4, .65, .88, 2);
    daylight.name = 'GreenhouseEntryLight';
    daylight.position.set(.36,2.47,2.73);
    daylight.target.position.set(.24,1.03,-.17);
    root.add(daylight,daylight.target);
    lights.push({light:daylight, intensity:daylight.intensity, distance:daylight.distance});
    return lights;
}
