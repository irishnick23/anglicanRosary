// Audio runs only after the listener selects a spoken mode. No microphone is used.
const narrator = (() => {
  const audio = new Audio();
  audio.preservesPitch = true;
  const speeds = [0.7, 0.75, 0.8, 0.85, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.25];
  const speedKey = 'office-playback-speed';
  let speed = 1;
  try {
    const savedSpeed = Number(localStorage.getItem(speedKey));
    if (speeds.includes(savedSpeed)) speed = savedSpeed;
  } catch {}
  const speedPicker = document.createElement('select');
  speedPicker.setAttribute('aria-label', 'Anselm playback speed');
  for (const rate of speeds) speedPicker.add(new Option(rate + '×', String(rate)));
  speedPicker.value = String(speed);
  function applySpeed() {
    audio.defaultPlaybackRate = speed;
    audio.playbackRate = speed;
  }
  speedPicker.onchange = () => {
    speed = Number(speedPicker.value);
    applySpeed();
    try { localStorage.setItem(speedKey, String(speed)); } catch {}
  };
  const root = () => document.getElementById('app');
  const get = s => root().querySelector(s);
  let worker, queue=[], position=0, serial=0, timer, url, paused=false;
  let active=false, rendering=null, message='', mode='silent', failure='', saved=0;
  const clips=new Map();
  // Retire the old mixed cache, leaving the shared voice model intact.
  if ('caches' in window) {
    try { caches.delete('office-clips-anselm-pulpit-v1').catch(()=>{}); } catch {}
  }
  const prayerCache='office-regular-prayers-anselm-pulpit-v1';
  const regularSections=new Set([
    'confession of sin','preces','invitatory','first canticle','second canticle',
    'the apostle s creed','the apostles creed','the prayers','final prayers','dismissal'
  ]);
  function keepPrayer(selected,section){
    return (selected==='morning_prayer'||selected==='evening_prayer') &&
      regularSections.has(key(section));
  }
  const recordings = [
    'The Lord Almighty grant us a peaceful night and a perfect end. Amen.',
    'Guide us waking, O Lord, and guard us sleeping; that awake we may watch with Christ, and asleep we may rest in peace.',
    'The almighty and merciful Lord, Father, Son, and Holy Spirit, bless us and keep us, this night and evermore. Amen.'
  ];
  const key = str => str.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
  function plain(line) {
    const node=document.createElement('template');
    node.innerHTML=String(line.content||'');
    node.content.querySelectorAll('script,style,sup,.footnotes,.crossrefs,.crossreference,.chapternum,.vnumVis,.footnote,.versenum,.passage-other-trans,.passage-scroller,.publisher-info,h1,h2,h3,h4').forEach(x=>x.remove());
    node.content.querySelectorAll('br,p,div').forEach(x=>x.append(' '));
    return node.content.textContent.replace(/Lᴏʀᴅ/g,'Lord').replace(/Gᴏᴅ/g,'God').replace(/\*/g,' ').replace(/\s+/g,' ').trim();
  }
  function script(modules, responsive) {
    const out=[];
    for(const m of modules){
      let title=m.name,role='',buf='';
      function emit(text,who){
        if(!text)return;
        const clip=recordings.findIndex(r=>key(r)===key(text));
        out.push({title,section:m.name,text,who,clip});
      }
      function flush(){
        let rest=buf.trim();buf='';
        while(rest.length>215){
          const part=rest.slice(0,215);
          let end=Math.max(...Array.from(part.matchAll(/[.!?;:][”"’]?\s/g),x=>x.index+x[0].length),0);
          if(end<75)end=part.lastIndexOf(', ')+1;
          if(end<75)end=part.lastIndexOf(' ');
          if(end<1)end=215;
          emit(rest.slice(0,end).trim(),role);
          rest=rest.slice(end).trim();
        }
        emit(rest,role);
      }
      for(const line of m.lines){
        const t=line.line_type;
        if(t==='spacer'||t==='audio'){flush();continue}
        const text=plain(line);
        if(!text)continue;
        if(t==='heading'){flush();title=text;continue}
        if(t==='rubric'){
          flush();
          if(/silence (may be|is|shall be|should be) kept|silent prayer/i.test(text))emit('Keep a moment of silence.','silence');
          continue;
        }
        if(!['leader','leader_dialogue','congregation','congregation_dialogue','html','reader','speaker'].includes(t))continue;
        const who=responsive&&t.startsWith('congregation')?'you':'narrator';
        if(role!==who||t==='html'||t==='reader'||t==='speaker'||(buf&&line.preface)||recordings.some(r=>key(r)===key(buf)))flush();
        role=who;
        if(buf&&buf.length+text.length>210&&/[.!?;:]$/.test(buf))flush();
        buf+=(buf?' ':'')+text;
        if(t==='html'||t==='reader'||t==='speaker'||t.endsWith('dialogue')||key(text)==='amen')flush();
        if(t==='speaker'&&/intercession/i.test(text))emit('Offer your prayers and thanksgivings.','silence');
      }
      flush();
    }
    if(!responsive){
      for(let j=0;j+1<out.length;j++){
        const a=out[j],b=out[j+1];
        if(a.who!=='narrator'||b.who!=='narrator'||a.section!==b.section||key(b.text)!=='amen')continue;
        const clip=recordings.findIndex(r=>key(r)===key(a.text+' '+b.text));
        if(clip>=0)out.splice(j,2,{...a,text:recordings[clip],clip});
      }
    }
    return out;
  }
  function halt(){
    serial++;
    clearTimeout(timer);
    audio.onended=audio.onerror=null;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if(url)URL.revokeObjectURL(url);
    url=null;
  }
  function stop(){
    active=false;halt();
    worker?.terminate();worker=null;rendering=null;
    queue=[];clips.clear();message=failure='';
  }
  function pick(value){
    mode=value;
    try{localStorage.setItem('office-reader',mode)}catch{}
    if(mode==='silent')return;
    // Use the same audio element for every passage, including on iOS.
    const bytes=new Uint8Array(844),v=new DataView(bytes.buffer);
    for(const [offset,s] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])
      for(let j=0;j<s.length;j++)bytes[offset+j]=s.charCodeAt(j);
    for(const [at,n] of [[4,836],[16,16],[24,8000],[28,16000],[40,800]])v.setUint32(at,n,true);
    for(const [at,n] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(at,n,true);
    audio.src='data:audio/wav;base64,'+btoa(String.fromCharCode(...bytes));
    audio.play().catch(()=>{});
  }
  function displayInfo(value){
    if (!active) return;
    const showVoice = value === 'Anselm' || value === 'Paused';
    get('.reading-speed').hidden = !showVoice;
    get('[data-info]').textContent = value === 'Anselm' ? '' : value;
  }
  function transition(){
    if(position+1>=queue.length)return home('Office complete.');
    show(position+1);
  }
  function synthError(err){
    console.warn('Anselm:',err);
    worker?.terminate();worker=null;rendering=null;
    failure='Audio unavailable. Check your connection or try silent prayer.';
    if(active&&!audio.hasAttribute('src')&&queue[position].who==='narrator'){
      displayInfo(failure);
      get('[data-control]').textContent='Retry';
    }
  }
  function startWorker(){
    const w=new Worker('./audio/reader.js?v=anselm1',{type:'module'});
    worker=w;
    w.onerror=e=>{if(worker===w)synthError(e.message)};
    w.onmessage=({data})=>{
      if(worker!==w)return;
      if(data.message){
        message=data.message;
        if(!audio.hasAttribute('src')&&queue[position].who==='narrator'&&!paused)displayInfo(message);
        return;
      }
      if(data.error)return synthError(data.error);
      const {text,retain}=rendering;rendering=null;message='';
      const blob=new Blob([data.wav],{type:'audio/wav'});
      clips.set(text,blob);
      if(clips.size>20)clips.delete(clips.keys().next().value);
      if(retain)cacheWrite(text,blob);
      if(queue[position].text===text&&!paused&&!audio.hasAttribute('src'))run();
      prepare();
    };
  }
  async function cacheKey(text){
    const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
    return new URL('./audio/cache-anselm-pulpit-v1/'+Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join(''),location.href).href;
  }
  async function cacheWrite(text,blob){
    try{
      const c=await caches.open(prayerCache);
      await c.put(await cacheKey(text),new Response(blob));
      if(++saved%12===1){
        const keys=await c.keys();
        await Promise.all(keys.slice(0,Math.max(0,keys.length-120)).map(k=>c.delete(k)));
      }
    }catch{}
  }
  async function prepare(){
    if(!active||rendering||failure)return;
    const next=queue.slice(position,position+5).find(p=>p.who==='narrator'&&p.clip<0&&!clips.has(p.text));
    if(!next)return;
    rendering={text:next.text,retain:keepPrayer(office,next.section)};
    const token=next;
    if(rendering.retain)try{
      const cache=await caches.open(prayerCache);
      const hit=await cache.match(await cacheKey(next.text));
      if(hit){
        const blob=await hit.blob();
        if(!active||!queue.includes(token))return;
        clips.set(next.text,blob);
        if(clips.size>20)clips.delete(clips.keys().next().value);
        rendering=null;
        if(queue[position].text===next.text&&!paused&&!audio.hasAttribute('src'))run();
        return prepare();
      }
    }catch{}
    if(!active||!queue.includes(token))return;
    try{
      if(!worker)startWorker();
      worker.postMessage({id:position,text:next.text.replace(/[“”]/g,'"').replace(/’/g,"'")});
    }catch(e){synthError(e)}
  }
  function run(){
    const p=queue[position],token=serial,control=get('[data-control]');
    if(!active||paused||p.who!=='narrator')return;
    if(!audio.hasAttribute('src')){
      if(p.clip>=0)audio.src='./audition/anselm-pulpit'+p.clip+'.mp3';
      else if(clips.has(p.text)){
        url=URL.createObjectURL(clips.get(p.text));audio.src=url;
      }else{
        control.textContent=failure?'Retry':'Pause';
        displayInfo(failure||message||'Preparing reading…');prepare();return;
      }
    }
    function blocked(){
      if(!active||token!==serial)return;
      paused=true;control.textContent='Play';displayInfo('Tap Play to hear Anselm.');
    }
    audio.onerror=()=>{if(token===serial){halt();paused=true;control.textContent='Retry';displayInfo('Unable to play this passage.')}};
    audio.onended=()=>{
      if(token!==serial)return;
      const delay=queue[position+1]?.section!==p.section?1600:420;
      timer=setTimeout(()=>{if(token===serial&&!paused)transition()},delay);
    };
    applySpeed();
    control.textContent='Pause';displayInfo('Anselm');
    audio.play().catch(blocked);
    prepare();
  }
  function show(i){
    halt();position=i;paused=false;
    const p=queue[i],yourTurn=p.who==='you',quiet=p.who==='silence';
    root().innerHTML='<section class="screen screen--prayer spoken"><div class="prayer-main"><header><span class="meta"></span><h2 class="prayer-title"></h2></header><div class="prayer-text stanza-wrap"></div><div class="reading-settings"><label class="reading-speed" title="Playback speed" hidden>Anselm</label><div class="meta" data-info role="status"></div></div></div><footer><button class="quiet" data-home>Offices</button><button class="quiet" data-prev>Back</button><button class="quiet" data-control>Pause</button><button class="quiet" data-forward>Next</button></footer></section>';
    get('.reading-speed').append(speedPicker);
    get('header span').textContent=offices[office]+' · '+(i+1)+' / '+queue.length;
    get('h2').textContent=p.title;
    get('.prayer-text').textContent=p.text;
    get('[data-prev]').disabled=i===0;
    get('[data-prev]').onclick=()=>show(i-1);
    const forward=get('[data-forward]'),control=get('[data-control]');
    forward.textContent=i===queue.length-1?'Finish':yourTurn||quiet?'Continue':'Next';
    forward.onclick=transition;
    if(yourTurn||quiet){
      control.hidden=true;
      displayInfo(yourTurn?'Your response · Tap Continue when ready':mode==='listen'?'A moment of silence':'Continue when ready');
      get('.prayer-text').onclick=transition;
      if(quiet&&mode==='listen')timer=setTimeout(transition,8000);
      prepare();
    }else{
      control.onclick=()=>{
        if(failure&&!audio.hasAttribute('src')){failure=message='';paused=false;run();return}
        if(paused){paused=false;run();return}
        if(audio.ended){clearTimeout(timer);return show(i)}
        paused=true;audio.pause();control.textContent='Resume';displayInfo('Paused');
      };
      run();
    }
    window.scrollTo(0,0);
  }
  function begin(modules){
    if(mode==='silent')return false;
    queue=script(modules,mode==='responsive');
    if(!queue.length)throw Error('No readings');
    active=true;session.status='spoken';
    GLOBAL_CANVAS.classList.remove('visible');
    show(0);
    return true;
  }
  return {stop,pick,begin,script};
})();
