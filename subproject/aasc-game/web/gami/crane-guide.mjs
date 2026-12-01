// 步骤卡只解释鼠标操作，不触发纸形生成，也不修改或读取作品存档。
export function initCraneGuide(){
  const steps=[
    ['先压出四方向折痕','拖一角对准斜对角，松手点“压平”，再点“展开上一折”。另一条对角也这样做。随后将两组对边分别对齐、压平、展开。'],
    ['扶住中心，收拢纸角','点“按住”，再点纸的中心交点。抓标记纸角沿箭头拖到圆环，进度到位后松手点“压实底形”，再“松开扶纸”。可分几次拖；反向拖可展开。'],
    ['上层左边折向中线','必要时点“选纸层”，点重叠边并选靠近你的纸瓣。拖上层左下边到竖直中线，看到“边已对齐”后松手、压平、展开上一折。'],
    ['右边同样留痕','把上层右下边拖到中线，压平后展开。两侧各留下一条斜折痕。'],
    ['折下闭合的顶角','把闭合顶角向下拖，让新折线对齐左右两条斜折痕的交点。吸附到交点连线后压平。'],
    ['掀起上层纸袋','抓最上层下角，沿出现的箭头向上拖到圆环。两侧会沿预折痕内收；显示已打开后松手点“压实纸瓣”。可分次拖动或回拖。'],
    ['翻面，完成另一半','点“翻面”再“居中”。未打开的尖角现在朝上：将它左右两条外边折向中线再展开，再抓这个尖角沿箭头拖开、压实，得到鸟基。'],
    ['缩窄四条下边','找到分叉的两个细尖，将这一端左右外边分别折向中线并压平；翻面重复。这次不展开。重叠边选错时用“选纸层”高亮确认。'],
    ['抽出颈和尾','用“选纸层”分别抓住下方两个细尖，向左上、右上拖开后压平。一次只移动一个细尖。'],
    ['折出头尖','选颈的尖端，向下折一小段。松手后点“折入夹层”，再压平。夹层入口会辅助让开覆盖的纸层。'],
    ['分别展开两翼','选一片宽翼，将尖端朝身体另一侧拖折。松手后拖“折角”滑块到约65°，点“保持角度”；翻面后同样展开另一翼。'],
    ['整理与保存','右键拖空白处查看立体形状，滚轮缩放，“居中”找回纸张。每次确认都会自动保存；“撤销”退回一步，展开上一折会保留折痕。']
  ];
  const $=id=>document.getElementById(id);let index=0;
  function render(){const [title,body]=steps[index];$('guideTitle').textContent=(index+1)+' / '+steps.length+' · '+title;$('guideText').textContent=body;$('guidePrevious').disabled=index===0;$('guideNext').disabled=index===steps.length-1}
  $('guideToggle').onclick=()=>{$('craneGuide').hidden=!$('craneGuide').hidden;render()};
  $('guideClose').onclick=()=>{$('craneGuide').hidden=true};
  $('guidePrevious').onclick=()=>{index=Math.max(0,index-1);render()};
  $('guideNext').onclick=()=>{index=Math.min(steps.length-1,index+1);render()};render();
}
