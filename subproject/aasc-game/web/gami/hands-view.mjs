// 两个轻量手形表达抓取和扶纸，不创建额外 WebGL 场景，也不遮挡鼠标输入。
export function createHandsView(){
  const root=document.createElement('div');root.id='paperHands';root.setAttribute('aria-hidden','true');document.body.append(root);
  const hands=['扶','抓'].map((label,index)=>{
    const node=document.createElement('div');node.className='paperHand hand'+index;
    node.innerHTML='<svg viewBox="0 0 56 62"><path d="M17 56 8 38c-3-6 4-10 7-5l3 5V14c0-7 8-7 8 0v17-22c0-7 8-7 8 0v23-17c0-7 8-7 8 0v19-10c0-6 8-6 8 0v17c0 8-3 12-7 17Z"/></svg><span>'+label+'</span>';
    root.append(node);return node;
  });
  return {show(points=[]){
    hands.forEach((node,i)=>{
      const point=points[i];node.hidden=!point;
      if(!point)return;node.style.left=point.x+'px';node.style.top=point.y+'px';node.classList.toggle('pressing',!!point.press);
      node.querySelector('span').textContent=point.label||(i?'抓':'扶');
    });
  }};
}
