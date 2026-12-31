// Draw only recorded cut intervals. A red cross lasts until every client
// confirms the return. Glows and pulse lines are decorative.
export function drawTrace(canvas,r,ms,filmSeconds=null){
  const c=canvas.getContext('2d'),w=1200,h=900
  const red='#ff493e',cream='#fff2df',muted='#cebbb2',mint='#7cf3c1'
  const film=filmSeconds!==null,t=film?filmSeconds:ms/6000
  const when=e=>e.atMs+e.recoveryMs
  const worst=r.cuts.reduce((a,b)=>a.recoveryMs>b.recoveryMs?a:b)
  const done=r.cuts.filter(e=>when(e)<=ms).length
  const pad=n=>String(n).padStart(2,'0')
  const comma=n=>n.toLocaleString('en-US')
  function rect(x,y,width,height,color){
    c.fillStyle=color
    c.fillRect(x,y,width,height)
  }
  function words(str,x,y,size,ink=cream,align='left',big=false,max=1110){
    c.font=(big?'400 ':'700 ')+size+'px '+(big?'Poster':'OpenMono')+',monospace'
    c.fillStyle=ink
    c.textAlign=align
    c.fillText(String(str),x,y,max)
  }
  function headline(str,x,y,size,color=cream,align='left',max=1100){
    words(str,x,y,size,color,align,true,max)
  }
  function light(x,y,radius,ink){
    const g=c.createRadialGradient(x,y,0,x,y,radius)
    g.addColorStop(0,ink+'80')
    g.addColorStop(.36,ink+'29')
    g.addColorStop(1,ink+'00')
    rect(x-radius,y-radius,2*radius,2*radius,g)
  }
  function pulse(y,progress,ink,amp=1){
    const x=60+1080*progress
    light(x,y,148,ink)
    for(let k=0;k<9;k++){
      c.beginPath()
      for(let i=0;i<=1200;i+=2){
        const d=(i-x)/amp
        const beat=85*Math.exp(-((d/9)**2))-45*Math.exp(-(((d-16)/11)**2))-20*Math.exp(-(((d+16)/6)**2))
        const v=(k-4)*5*Math.sin(i*.014+t*3+k*.08)
        c.lineTo(i,y+v-beat*amp)
      }
      c.lineWidth=k===4?3:1.25
      c.strokeStyle=k===4?cream:ink+'97'
      c.stroke()
    }
  }
  const header=label=>{
    words('BLOODWIRE',52,59,30,red)
    words(label,1148,58,25,muted,'right')
    rect(52,82,1096,2,'#52302d')
  }
  const footer=label=>{
    rect(52,812,1096,2,'#52302d')
    words('BLOODWIRE.DEV',52,863,27,cream)
    words(label,1148,863,25,muted,'right')
  }
  c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0)
  rect(0,0,w,h,'#090707')
  light(960,10,640,'#70131a')
  light(180,960,560,'#4a0d0e')
  for(let x=12;x<w;x+=24)for(let y=12;y<h;y+=24)rect(x,y,1.8,1.8,'#e89f8624')
  if(film && t<2.3){
    header('FIELD TEST   /   0.5.0')
    const a=Math.min(1,t*3.8)
    headline(r.clients+' CLIENTS.',600,338+24*(1-a)**3,238,cream,'center')
    pulse(442,t/2.3,red)
    const second=t<1.05?r.rooms+' ROOMS.':r.plannedCuts+' CUTS.'
    headline(second,600,730,230,red,'center')
    footer('ONE MACHINE    /    '+r.seconds+' SECONDS')
  }else if(film && t>=5.6 && t<10.1){
    const f=t-5.6,p=Math.min(1,f/2.1),ok=p>=1,ink=ok?mint:red
    header('SLOWEST RECOVERY   /   SLOW MOTION')
    words('ROOM '+pad(worst.room)+'   /   PLAYER '+worst.player,52,153,35)
    headline(ok?'BACK IN PLAY.':'SOCKET CUT.',50,360,181,ink)
    light(985,492,240,ink)
    for(let j=0;j<r.players;j++){
      const x=54+j*279,hit=j+1===worst.player
      rect(x,420,252,154,hit?ink:'#382322')
      rect(x+2,422,248,150,hit?(ok?'#103327':'#4b0c10'):'#130d0c')
      headline('P'+(j+1),x+25,530,80,hit?ink:cream)
      words(hit?(ok?'BACK':'CUT'):'ON',x+228,516,34,hit?ink:muted,'right')
    }
    rect(53,613,1094,8,'#503735')
    rect(53,613,1094*p,8,ink)
    headline((p*worst.recoveryMs).toFixed(1)+' ms',51,761,110,cream)
    words(ok?worst.confirmedBy+'/'+r.players+' SEE FRESH INPUT':'WAITING FOR INPUT',1147,703,36,ink,'right')
    words(ok?'SAME SEAT + SCORE':'FROM THE SAME SEAT',1147,754,32,cream,'right')
    footer('LOCAL WEBSOCKETS   /   RECORDED')
  }else if(film && t>=12.5 && t<16.1){
    header('RESULTS   /   LOCAL LOOPBACK')
    words('RECOVERIES CONFIRMED BY ALL FOUR CLIENTS',54,159,32)
    headline(r.completedCuts+' / '+r.plannedCuts,44,445,291,mint)
    pulse(517,Math.min(1,(t-12.5)/3.6),red,.52)
    for(const [i,n,label] of [[0,comma(r.inputs),'INPUTS SENT'],[1,Math.round(r.recoveryMs.p95)+' ms','P95 RECOVERY']]){
      headline(n,53+i*565,703,131,cream,'left',523)
      words(label,56+i*565,769,31,red)
    }
    footer('1 HOST   /   '+r.clients+' CLIENTS   /   '+r.seconds+' SEC')
  }else if(film && t>=16.1){
    header('MULTIPLAYER SDK   /   OPEN SOURCE')
    headline('BREAK IT',600,326,213,cream,'center')
    headline('YOURSELF.',600,560,217,red,'center')
    pulse(630,(t-16.1)/3.9,red,.5)
    words('node cli.mjs soak --rooms '+r.rooms+' --players '+r.players,600,722,40,cream,'center')
    words('--cuts '+(r.plannedCuts/r.rooms)+' --seconds '+r.seconds+' --seed '+r.seed,600,774,40,cream,'center')
    footer('DOWNLOAD THE DEVKIT')
  }else{
    header('LOOPBACK   /   '+r.rooms+' ROOMS   /   '+r.clients+' CLIENTS')
    headline(done+' / '+r.plannedCuts,50,228,132,done===r.plannedCuts?mint:cream)
    words('RECOVERIES',1146,164,44,cream,'right')
    words('ALL '+r.players+' CLIENTS CONFIRMED',1146,222,32,muted,'right')
    for(let i=0;i<r.rooms;i++){
      const x=53+i%8*138,y=275+Math.floor(i/8)*102
      const cut=r.cuts.findLast(e=>e.room===i+1 && e.atMs<=ms)
      const dt=cut ? ms-when(cut):Infinity
      const pending=dt<0,flash=dt<750
      const ink=pending?red:mint
      rect(x,y,126,90,flash?ink:'#4e3735')
      rect(x+2,y+2,122,86,pending?'#631114':flash?'#103327':'#150f0f')
      if(flash)light(x+63,y+45,92,ink)
      words(pad(i+1),x+12,y+36,28,flash?cream:muted)
      if(flash)words(pending?'CUT':'OK',x+114,y+36,26,ink,'right')
      for(let j=0;j<r.players;j++){
        const left=x+14+j*27,top=y+55,chosen=flash && j+1===cut.player
        if(chosen&&pending){
          c.save()
          c.translate(left+8,top+8)
          c.rotate(Math.PI/4)
          rect(-14,-3,28,6,cream)
          rect(-3,-14,6,28,cream)
          c.restore()
        }else rect(left,top,17,17,chosen?ink:flash?cream:'#ebc9b6')
      }
    }
    for(const e of r.cuts){
      const x=53+1093*e.atMs/r.durationMs
      rect(x,702,2,33,when(e)<=ms?mint:e.atMs<=ms?red:'#614440')
    }
    const pos=53+1093*ms/r.durationMs
    light(pos,720,65,red)
    rect(pos-2,693,5,51,cream)
    words((ms/1000).toFixed(2)+' s',52,786,33)
    words('× CUT',700,786,32,red,'right')
    words('■ VERIFIED',1148,786,32,mint,'right')
    footer(film?'RECORDED   /   FAST FORWARD':'RECORDED   /   '+r.seconds+' SEC')
  }
  for(let y=0;y<h;y+=4)rect(0,y,w,1,'#17060516')
}
