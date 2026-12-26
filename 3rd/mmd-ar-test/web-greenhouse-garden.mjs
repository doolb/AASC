// 一个复合花冠或一条蕨叶只生成一份原型。各层花瓣不共享边界法线，层与层之间留下真实空隙。
function separatePatches(kit, name, count, columns, rows, point) {
    const { T } = kit;
    const vertices = [], colors = [], index = [];
    for (let p = 0; p < count; ++p) {
        for (let j = 0; j <= rows; ++j) for (let i = 0; i <= columns; ++i) {
            const [x,y,z,r,g,b] = point(p, 2*i/columns-1, j/rows);
            const k = vertices.length / 3;
            vertices.push(x,y,z);
            colors.push(r,g,b);
            if (!i || !j) continue;
            const a = k-columns-2;
            index.push(a,a+1,k,a,k,k-1);
        }
    }
    const geometry = new T.BufferGeometry();
    geometry.name = name;
    geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
    geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    geometry.setIndex(index);
    geometry.computeVertexNormals();
    return geometry;
}

function peony(kit, detail) {
    const rand = kit.random(65+detail);
    const layers = detail === 2 ? [9,8,7,6,5,4,3,3] : [6,5,4,3];
    const petals = [];
    layers.forEach((n,j) => {
        for (let i=0; i<n; ++i) petals.push({
            angle:(i+rand()*.15)*kit.TAU/n+j*1.96,
            half:4.32/n, size:1+rand()*.09, level:j/(layers.length-.24)
        });
    });
    const fine = detail === 2;
    return separatePatches(kit, fine?'GreenhousePeonies':'GreenhouseRoses',petals.length,fine?8:4,fine?5:3,
        (id,u,v) => {
            // 随花心向外卷舒。顶缘起伏、边缘透亮，花瓣根部保留偏暖的接触暗部。
            const {angle,half,size,level} = petals[id];
            const a = angle + half*u*(.77+.3*v) + .395*v;
            const s = size*(1-level);
            const curl = Math.pow(v,6);
            const edge = 1 - .278*u*u + .025*Math.sin(9*u+angle*9) - .039*Math.cos(u*11);
            const radius = s*(.29+(.59-.175*level)*v+.139*curl)*edge;
            const billow = .049*Math.cos(9*u+angle)*curl;
            const z = -.48 + level*.55 + (.59+level*.22)*v + .19*Math.sin(v*2.52)
                - .091*curl + (.12*u-.22*u*u)*v + billow;
            const d = .166 + .625*Math.pow(v,1.85)+.265*curl+.085*Math.cos(10*u+angle)*v;
            const bright = (.54+.36*(1-level))*(.89+.115*Math.sin(a*2.27+level));
            return [radius*Math.sin(a),radius*Math.cos(a),z,
                (.178+d)*bright,Math.max(.043,d-.065)*bright,Math.max(.056,d-.04)*bright];
        });
}

function daisy(kit) {
    return separatePatches(kit,'GreenhouseFlorets',6,3,2,(i,u,v)=>{
        const a = i*kit.TAU/7+.08*Math.cos(i*3);
        const x = u*(.036+.42*Math.pow(Math.sin(Math.PI*v),.61));
        const y = .08+v*(.94-.13*u*u);
        const d = .31+.86*v;
        return [x*Math.cos(a)+y*Math.sin(a),y*Math.cos(a)-x*Math.sin(a),.36*v+.105*u*u,d,d*.96,d*.89];
    });
}

function orchid(kit) {
    return separatePatches(kit,'GreenhouseOrchids',7,6,4,(i,u,v)=>{
        const a = [0,2.37,-2.37,1.37,-1.37,Math.PI,Math.PI][i];
        const lip = i>=5;
        const side = i===3 || i===4;
        const m = .02+Math.sin(Math.PI*v*.87)**.74;
        const w = lip ? .24 : (side ? .68 : .37);
        const x = u*m*w;
        const y = v*(lip ? .42 : 1)*(1-.19*u*u);
        const d = .55+.58*v;
        const z = v*.27+u*u*.085+(side ? .13 : 0)+(lip ? .37 : 0);
        return [x*Math.cos(a)+y*Math.sin(a),y*Math.cos(a)-x*Math.sin(a),z,d,lip ? .07 : d*(.62+.38*v),lip ? .14 : d*(.74+.26*v)];
    });
}

// 叶脉沿中线凸起，两侧外缘略向下翻。植株之间共用少量形状原型。
function leaf(kit, long, small = false) {
    const geom = kit.surface(small ? 2 : 4, long ? 8 : (small ? 4 : 5),(u,v)=>{
        const side = 2*u-1;
        const shape = Math.pow(Math.max(0,Math.sin(v*Math.PI)),long ? .79 : .52);
        const ridge = Math.abs(side);
        const tone = (.29+.64*v+.11*Math.cos(17*v+2*side))*(1-.22*ridge);
        const vein = ridge<.01 ? (small ? .095 : .20) : 0;
        const d = tone + vein;
        return [side*(.013+.64*shape),v,(long?1.26:.68)*v*v-.24*ridge*shape, d*1.06,d,d*.76];
    });
    geom.name = long ? 'GreenhouseBlades' : (small ? 'GreenhouseLeaflets' : 'GreenhouseLeaves');
    return geom;
}

function fern(kit) {
    return separatePatches(kit,'GreenhouseFern',37,2,3,(i,u,v)=>{
        if (i===36) {
            return [.006*u,.323*Math.sin(3.58*v)-.51*v*v,v,.56,.75,.45];
        }
        const side = i%2 ? 1 : -1;
        const j = (Math.floor(i/2)+.35)/18;
        const breadth = .019+Math.sin(j*Math.PI)**.48*.107;
        const fraction = j+.017*u*(.48+Math.sin(v*2.9))+.049*v;
        const light = .42+.44*v+.34*j;
        return [side*(.002+breadth*v),.323*Math.sin(3.58*fraction)-.51*fraction*fraction-.044*v*v,
            fraction,light*.84,light,light*.74];
    });
}

export function buildGarden(kit) {
    const { T, TAU, root, group, box, surface, rod, cylinder, tube, ring, lathe, solid } = kit;
    const rand = kit.random(4828);
    const choose = list => list[Math.floor(rand()*list.length)];
    const garden = group(root,'GreenhouseConservatory');
    const lush = peony(kit,2), rose = peony(kit,1), small = daisy(kit), moth = orchid(kit);
    const broad = leaf(kit,false), leaflet = leaf(kit,false,true), blade = leaf(kit,true), feather = fern(kit);
    const bud = new T.SphereGeometry(1,6,4);
    const greens = [0x397349,0x3c6a37,0x608341,0x285f3f,0x426b43,0x184730,0x7a9854];
    const darks = [0x1a442c,0x215339,0x27472e,0x365331,0x233d23];
    const creams = [0xffe6cb,0xfffbe6,0xfcd9bd,0xffedd3];
    const pinks = [0xed8c97,0xffc6bd,0xf39182,0xeaa2a4,0xffb39d];
    const pos = (origin,x,y,z) => [origin[0]+x,origin[1]+y,origin[2]+z];
    const rotation = (tilt,spin,roll) => new T.Quaternion().setFromEuler(new T.Euler(tilt,spin,roll,'YXZ'));
    const size = r => [r,r,r];
    const foliage = (at, length, width, yaw, bend, tint, proto = broad) => {
        const shape = proto === broad && length < .144 ? leaflet : proto;
        solid(garden,shape,tint,at,[width,length,length],rotation(bend,yaw,(rand()-.5)*.3),-.82);
    };
    function blossom(at,r,tint,proto = rose,tilt = -.46,yaw = .21) {
        solid(garden,proto,tint,at,size(r),rotation(tilt,yaw,rand()*TAU),-.57);
    }
    const flowerpot = (at,r,shade) => {
        const cache = group(garden,'GreenhousePlanter',at);
        cache.scale.setScalar(r);
        lathe(cache,[0,0,0],[[.58,0],[.64,.14],[.59,.19],[.92,.88],[.94,1.06],[1,1.1],[1,1.21],[.86,1.22],[.8,1]],shade,.074,16);
        ring(cache,[0,1.125,0],1,.043,0xa57547,.38,true,16);
        ring(cache,[0,.17,0],.639,.033,0x89583e,.22,true,16);
        cylinder(cache,[0,1.104,0],.91,.91,.067,0x33251e,0,14);
        return pos(at,0,r*1.17,0);
    };
    function clump(at,r,n,proto=broad) {
        for (let i=0;i<n;++i) {
            const a = i*2.4;
            foliage(pos(at,.09*r*Math.sin(a),0,.09*r*Math.cos(a)),r*(.58+.68*rand()),r*(.27+.26*rand()),
                a,rand()*.96-.32,choose(greens),proto);
        }
    }
    function spray(base, height, r, amount, colors) {
        for (let i=0;i<amount;++i) {
            const angle = 2.38*i, d = Math.sqrt(i/amount);
            const tip = pos(base,Math.cos(angle)*r*d,height*(1-.37*d*d+.2*rand()),Math.sin(angle)*r*d);
            rod(garden,base,tip,.0025,0x47622e,0,4);
            blossom(tip,.018+.022*rand(),choose(colors),small,-.2-rand()*.77,rand()-.5);
        }
    }
    // 后方花架在人物身后，横梁和杆脚均为实物，错开上、下两排花盆。
    function floristShelf() {
        const shelf = group(garden,'GreenhouseFloristShelf');
        for (const y of [.201,.662,1.101]) {
            box(shelf,[-.42,y,-3.44],[1.854,.032,.339],0x885139,.16);
            box(shelf,[-.42,y-.012,-3.278],[1.873,.046,.024],0x452d23,.38);
            box(shelf,[-.42,y+.007,-3.256],[1.882,.009,.01],0xca955f,.42);
        }
        for (const x of [-1.332,.492]) for (const z of [-3.59,-3.28]) {
            rod(shelf,[x,.008,z],[x,1.182,z],.015,0x392b20,.27);
            cylinder(shelf,[x,.038,z],.028,.032,.058,0xb58850,.51);
        }
        for (let row=0;row<3;row++) for (let i=0;i<7;++i) {
            const x = -1.192 + .26*i + .04*(rand()-.5);
            const p = flowerpot([x,[.217,.678,1.117][row],-3.437+.074*(rand()-.5)],
                .066+rand()*.043,choose([0xbe7b52,0x8a4f35,0xaf5d42,0x946654,0xa5613b]));
            clump(p,.113+rand()*.048,11, i%3 ? broad : blade);
            if (i%3 || row===1) {
                const colors = [creams,pinks,[0xb081bd,0xd6a7cd,0xd8bcfb],[0xecc27b,0xfce8c5]];
                spray(p,.111+.112*rand(),.091,13,choose(colors));
            }
        }
        for (const [x,z,h] of [[-1.6,-2.63,.78],[.723,-3.39,.592],[-1.9,-3.21,.64]]) {
            const base=flowerpot([x,0,z],.175,0x875839);
            for (let i=0;i<16;i++) {
                const yaw=TAU*i/16;
                const p=pos(base,.13*Math.sin(yaw),h*(.44+rand()*.94),.127*Math.cos(yaw));
                rod(garden,base,p,.0041,0x55784b,0,5);
                solid(garden,feather,choose(greens),p,size(.29+rand()*.34),rotation(-.87*rand(),yaw,.08),-.89);
            }
            clump(base,.47,14,blade);
        }
    }

    function bush(center,extent,count,flowerCount,pal) {
        const [w,h,d]=extent;
        // 侧后方能看见灌木底部。每株保留独立的花盆、根茎及分枝，避免环绕后花团悬空。
        const potHeight = Math.min(.29,center[1]*.51);
        const stem = [center[0],potHeight-.025,center[2]];
        const base = group(garden,'GreenhouseShrubPot',[center[0],0,center[2]]);
        base.scale.set(w*.83,potHeight,d*.83);
        lathe(base,[0,0,0],[[.56,.02],[.59,.12],[.58,.21],[.97,.83],[1,.86],[1,1],[.91,1],[.84,.81]],0x87503d,.18,16);
        ring(base,[0,.92,0],1,.029,0xc89c5f,.64,true,16);
        cylinder(base,[0,.86,0],.86,.86,.1,0x43261f,0,12);
        rod(garden,stem,center,.027,0x5f472e,0,6);
        for (let j=0;j<7;++j) {
            const a = j*TAU/7;
            rod(garden,stem,pos(center,.61*w*Math.cos(a),-.24*h,.61*d*Math.sin(a)),.012,0x595031,0,5);
        }
        for (let i=0;i<count;++i) {
            const a=TAU*rand(), y=rand()*1.8-.85;
            const s=Math.sqrt(1-y*y)*(.71+.29*rand());
            const p=pos(center,w*s*Math.sin(a),h*y,d*s*Math.cos(a));
            const l=.068+rand()*.111;
            foliage(p,l,l*(.44+.27*rand()),a+rand()-.5,.27+rand()*.84,choose(i%3?greens:darks));
        }
        for (let i=0;i<flowerCount;++i) {
            const a = rand()*Math.PI*1.47-.735*Math.PI;
            const y = rand()*1.39-.394, s=Math.sqrt(1-y*y);
            const tip=pos(center,(w+.06)*s*Math.sin(a),h*y+.065,(d+.098)*s*Math.cos(a));
            const radius = .035+rand()*.042;
            rod(garden,center,tip,.005,0x395432,0,5);
            blossom(tip,radius,choose(pal),rose,-.37-rand()*.57,.3+a*.29);
        }
    }

    function flowerBeds() {
        // 背景两片花团与左侧攀缘月季形成高度差，人物左肩上方保留轮廓。
        kit.cutaway.obstacle(1.127,-3.355,.71, () => {
            bush([1.127,.574,-3.355],[.428,.398,.275],135,28,creams);
            clump([1.525,.323,-3.385],.448,24,blade);
        });
        kit.cutaway.obstacle(-1.718,-1.247,.75, () => {
            bush([-1.718,.573,-1.247],[.423,.422,.437],190,32,creams);
        });
        kit.cutaway.obstacle(-1.45,.08,.9, () => {
            bush([-1.34,.681,-.012],[.549,.378,.439],217,38,[...pinks,...creams]);
            bush([-1.659,1.032,.248],[.269,.34,.325],106,14,pinks);
            for (let i=0;i<12;++i) {
                const p=[-1.715+rand()*.295,1.184+rand()*.414,.371+rand()*.182];
                const stem = pos(p,.046,-.592,-.119);
                rod(garden,stem,p,.0041,0x4d6232,0,5);
                for (let k=1;k<6;++k) foliage(pos(p,0,-.094*k,0),.069,.072,k*2.42,.52,choose(greens));
                blossom(p,.042+.029*rand(),choose(i%2?pinks:creams),rose,-.365,.4);
            }
        });
        clump([-.988,.025,-1.384],.376,22,blade);
        kit.cutaway.obstacle(-.839,1.732,.75, () => {
            bush([-.839,.382,1.732],[.427,.262,.463],189,13,creams);
        });
        kit.cutaway.obstacle(2.652,1.565,.62, () => {
            bush([2.652,.235,1.565],[.375,.246,.318],168,8,creams);
        });
        const blooms = [[-1.005,.66,2.1,.098,0xffdbca],[-.732,.512,2.23,.116,0xe8919d],[-.628,.646,1.981,.106,0xffbac3],
            [-.836,.847,2.011,.105,0xffc6a1],[-.486,.403,2.283,.051,0xffecd3],[-.46,.499,2.12,.046,0xffe7ce],
            [-.349,.502,1.86,.066,0xf1a797],[2.287,.332,1.85,.082,0xffb486],[2.525,.485,1.71,.108,0xf9adb7],
            [2.628,.444,1.922,.096,0xfadda3],[2.795,.655,1.715,.093,0xffedce],[2.627,.64,1.38,.07,0xf2a3ae]];
        for (const [x,y,z,r,tint] of blooms) {
            kit.cutaway.obstacle(x,z,r*2.1+.2, () => {
                const base = [x,y-r*2.64,z-.062];
                rod(garden,base,[x,y,z],.009,0x3d5831,0,5);
                for(let i=0;i<12;i++) {
                    const a = i*2.39;
                    foliage(pos(base,r*.4*Math.sin(a),r*.76*rand(),r*.39*Math.cos(a)),r*1.41,r*.79,a,.12+rand()*.9,choose(darks));
                }
                blossom([x,y,z],r,tint,lush,-.28-rand()*.56,x<0 ? .33 : -.23);
            });
        }
    }

    function orchids(x,y,z,r) {
        const base=flowerpot([x,y,z],r,0xd2b393);
        clump(base,.214,16,blade);
        for (let j=0;j<4;j++) {
            const sign = j%2 ? -1 : 1;
            const span = .145+.127*rand(), h=.354+rand()*.204;
            const points = [];
            for (let i=0;i<=9;++i) {
                const u = i/9;
                const end=pos(base,sign*span*u*u,h*Math.sin(u*2.05),.081*u+.034*j);
                points.push(end);
                if (i<4) continue;
                const tint = j%2 ? 0xf1afb8 : 0xffe9e7;
                const center = pos(end,i%2 ? .031 : -.016,.006,.024);
                blossom(center,.045+rand()*.025,tint,moth,-.272,rand()-.5);
                solid(garden,bud,0xad4e65,pos(center,0,-.012,.021),size(.011));
            }
            tube(garden,points,.004,0x6d4e39,0,18,false,5);
        }
    }

    function lilies() {
        const calla = surface(11,9,(u,v)=>{
            const a = u*TAU*1.03, h=.3+.7*v;
            const r = .077+.287*Math.pow(v,2.45);
            return [r*Math.cos(a),v+.22*v*v*Math.sin(a),r*Math.sin(a),.62+.61*h, .76+.41*h,.43+.59*h];
        });
        for (const [x,z,tall] of [[-.858,.677,.678],[2.619,1.312,.614]]) {
            kit.cutaway.obstacle(x,z,.61, () => {
                clump([x,.224,z],.296,21,blade);
                for(let i=0;i<5;++i) {
                    const tip = [x+(rand()-.5)*.26,tall+rand()*.2-.08,z+rand()*.11];
                    rod(garden,[x,.099,z],tip,.006,0x698e38,0,6);
                    solid(garden,calla,0xffffe6,tip,size(.164),rotation(.41,.32,(rand()-.5)*1.57),-.18);
                    solid(garden,bud,0xffcb60,pos(tip,0,.105,.009),[.009,.057,.011]);
                }
            });
        }
    }

    function suspendedGarden() {
        const ivy = (top, length, side, flowers) => {
            const n = Math.max(5,Math.round(length*19));
            const stems = [];
            for (let i=0;i<=n;++i) {
                const u=i/n, a=2.3*i;
                const p=pos(top,.043*Math.sin(u*10+side)+side*u*u,-length*u,.036*Math.cos(u*9));
                stems.push(p);
                const s = (.068+.03*rand())*(1-.46*u);
                foliage(p,s,s*1.16,a,1.58+rand()*.93,choose(darks));
                if (flowers) blossom(pos(p,.019*Math.sin(a),-.023,.028),s*.54,choose(creams),small,.12,Math.cos(a));
            }
            tube(garden,stems,.0041,0x4f633a,0,n*2,false,4);
        };
        const baskets = [[-2.24,2.044,-1.57,.184,0],[-1.968,1.651,-2.48,.108,0],[-1.14,1.794,-3.22,.135,1],
            [.581,1.713,-3.25,.123,1],[1.584,1.663,-1.52,.114,0],[1.198,1.526,-2.82,.085,0]];
        for (const [x,y,z,r,hasFern] of baskets) {
            kit.cutaway.obstacle(x,z,r*2.1+.19, () => {
                const pot = flowerpot([x,y,z],r,0x75462b);
                for (const sign of [-1,1]) {
                    rod(garden,[x,y+.52,z],[x+r*.89*sign,y+r*1.12,z],.0038,0x6e5738,.47,5);
                }
                rod(garden,[x,y+.52,z],[x,3.57,z],.0046,0x6d573e,.39,5);
                clump(pot,r*.94,21);
                if (hasFern) {
                    for (let j=0;j<19;++j) {
                        const a = TAU*j/19;
                        solid(garden,feather,choose(greens),pot,size((1.71+rand()*1.39)*r),rotation(-.19+rand()*.94,a,0),-.87);
                    }
                    return;
                }
                for (let j=0;j<8;++j) {
                    const a = TAU*j/8;
                    const start=pos(pot,r*Math.sin(a),0,r*Math.cos(a));
                    ivy(start,r*(1.17+2.32*rand()),.066*Math.sin(a),false);
                }
            });
        }
        // 园艺横杆位于镜头与三面彩窗之间，与窗框的透视变化独立。
        for (const [from,to,count] of [
            [[-2.17,2.62,-2.85],[-.818,2.568,-3.27],42],
            [[1.09,2.419,-3.55],[1.87,2.245,-2.02],29],
            [[1.62,2.817,-.37],[2.429,2.573,-.15],32]
        ]) {
            rod(garden,from,to,.028,0x54452a,.22);
            for (let k=0;k<count;++k) {
                const p=from.map((start,axis)=>start+(to[axis]-start)*k/count);
                const a = TAU*rand();
                for (let m=0;m<4;++m) {
                    foliage(p,.057+rand()*.071,.061,a+1.57*m,rand()*3.31-.75,choose(k%3 ? darks : greens));
                }
                if (k%6===3) ivy(p,.12+.325*rand(),.115*(rand()-.5),k%4===1);
            }
        }
        ivy([2.401,2.51,-.15],1.023,-.048,false);
        rod(garden,[-.872,2.752,1.409],[-.276,2.752,1.409],.016,0x795231,.24);
        for (const x of [-.832,-.32]) rod(garden,[x,2.752,1.409],[x,3.57,1.409],.004,0x704129,.4);
        for (let k=0;k<10;k++) {
            const p = [-.844+.06*k,2.752,1.409];
            solid(garden,feather,choose(greens),p,size(.34+rand()*.23),rotation(.48+rand()*.94,k*.75,0),-.84);
        }
    }

    kit.cutaway.obstacle(-.42,-3.44,1.34, () => {
        floristShelf();
    });
    flowerBeds();
    kit.cutaway.obstacle(-.556,.758,.45, () => {
        orchids(-.556,0,.758,.128);
    });
    kit.cutaway.obstacle(2.63,1.278,.45, () => {
        orchids(2.63,.19,1.278,.14);
    });
    lilies();
    suspendedGarden();
    // 花床下缘的阔叶盖住远处的地脚线，让前景花朵之间的空隙仍能看到深浅不同的绿叶。
    for (const [x, y, z] of [[-1.34,.252,1.27],[-1.56,.23,.583],[-1.054,.08,1.56],[2.79,.157,1.19]]) {
        kit.cutaway.obstacle(x,z,.58, () => clump([x,y,z],.334,18));
    }
}
