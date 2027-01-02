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
  // PocketTTS writes canonical 44-byte WAV headers followed by mono s16 PCM.
  const aacConfig={
    codec:'mp4a.40.2',sampleRate:24000,numberOfChannels:1,bitrate:48000,
    aac:{format:'aac'}
  };
  let support;
  function canEncode(){
    return support ??= (async()=>{
      if(!window.AudioEncoder||!window.AudioData||
         !audio.canPlayType('audio/mp4; codecs="mp4a.40.2"'))return false;
      return (await AudioEncoder.isConfigSupported(aacConfig)).supported;
    })().catch(()=>false);
  }

  // Wrap raw AAC-LC access units in a single M4A track for HTMLAudioElement.
  // One contiguous chunk, 1024 samples per frame, no external muxer.
  function m4a(frames){
    const bytes=(...values)=>new Uint8Array(values);
    const zeros=n=>new Uint8Array(n);
    const ascii=s=>new TextEncoder().encode(s);
    const u32=n=>bytes(n>>>24,n>>>16,n>>>8,n);
    const box=(name,...parts)=>{
      const body=new Blob(parts);
      return new Blob([u32(body.size+8),ascii(name),body]);
    };
    const full=(name,...parts)=>box(name,u32(0),...parts);
    const rate=aacConfig.sampleRate,bitrate=u32(aacConfig.bitrate);
    const count=u32(frames.length),duration=u32(frames.length*1024);
    const matrix=new Blob([u32(65536),zeros(12),u32(65536),zeros(12),u32(0x40000000)]);
    const ftyp=box('ftyp',ascii('M4A '),u32(0),ascii('M4A isommp42'));
    const mvhd=full('mvhd',zeros(8),u32(rate),duration,u32(65536),bytes(1,0),
      zeros(10),matrix,zeros(24),u32(2));
    const tkhd=box('tkhd',u32(7),zeros(8),u32(1),zeros(4),duration,zeros(12),
      bytes(1,0,0,0),matrix,zeros(8));
    const mdhd=full('mdhd',zeros(8),u32(rate),duration,bytes(0x55,0xc4,0,0));
    const hdlr=full('hdlr',zeros(4),ascii('soun'),zeros(13));
    const dinf=box('dinf',full('dref',u32(1),box('url ',u32(1))));
    // AudioSpecificConfig 0x1308 = AAC-LC, frequency index 6 (24 kHz), mono.
    const esds=full('esds',bytes(3,25,0,1,0,4,17,0x40,0x15,0,8,0),
      bitrate,bitrate,bytes(5,2,0x13,0x08,6,1,2));
    const mp4a=box('mp4a',zeros(6),bytes(0,1),zeros(8),bytes(0,1,0,16),
      zeros(4),u32(rate*65536),esds);
    const stbl=box('stbl',full('stsd',u32(1),mp4a),
      full('stts',u32(1),count,u32(1024)),full('stsc',u32(1),u32(1),count,u32(1)),
      full('stsz',u32(0),count,...frames.map(f=>u32(f.length))),
      full('stco',u32(1),u32(ftyp.size+8)));
    const minf=box('minf',full('smhd',zeros(4)),dinf,stbl);
    const trak=box('trak',tkhd,box('mdia',mdhd,hdlr,minf));
    return new Blob([ftyp,box('mdat',...frames),box('moov',mvhd,trak)],{type:'audio/mp4'});
  }

  async function compressPrayer(wav){
    const buffer=await wav.arrayBuffer(),header=new DataView(buffer);
    if(buffer.byteLength<=44||header.getUint16(20,true)!==1||
       header.getUint16(22,true)!==1||header.getUint32(24,true)!==24000||
       header.getUint16(34,true)!==16)throw Error('Unexpected prayer audio format');
    const pcm=new Int16Array(buffer,44),frames=[];
    let failure;
    const encoder=new AudioEncoder({
      output(chunk){
        const frame=new Uint8Array(chunk.byteLength);
        chunk.copyTo(frame);
        frames.push(frame);
      },
      error(err){failure=err;}
    });
    try{
      encoder.configure(aacConfig);
      for(let i=0;i<pcm.length;i+=1024){
        const samples=pcm.subarray(i,i+1024);
        const data=new AudioData({format:'s16',sampleRate:24000,numberOfChannels:1,
          numberOfFrames:samples.length,timestamp:Math.round(i*1e6/24000),data:samples});
        try{encoder.encode(data)}finally{data.close()}
      }
      await encoder.flush();
      if(failure||frames.length*1024<pcm.length)throw failure||Error('Incomplete prayer audio');
      return m4a(frames);
    }finally{if(encoder.state!=='closed')encoder.close()}
  }

  // Replace existing WAV entries in place, one at a time. Resume after interruption.
  async function migratePrayers(){
    const done=prayerCache+'-aac48';
    try{
      if(localStorage.getItem(done)==='1'||!await canEncode())return;
      const cache=await caches.open(prayerCache);
      let complete=true;
      for(const request of await cache.keys()){
        try{
          const hit=await cache.match(request);
          if(!hit||hit.headers.get('Content-Type')!=='audio/wav')continue;
          const compressed=await compressPrayer(await hit.blob());
          await cache.put(request,new Response(compressed));
        }catch{complete=false}
      }
      if(complete)localStorage.setItem(done,'1');
    }catch{}
  }
  migratePrayers();
  const failedAudio=new Set();
  async function cacheWrite(text,blob){
    try{
      if(failedAudio.has(text)||!await canEncode())return;
      const c=await caches.open(prayerCache);
      blob=await compressPrayer(blob);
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
    if(rendering.retain&&!failedAudio.has(next.text))try{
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
    audio.onerror=()=>{
      if(token!==serial)return;
      if(clips.get(p.text)?.type==='audio/mp4'){
        // Regenerate locally if this browser cannot decode a cached file.
        failedAudio.add(p.text);
        clips.delete(p.text);
        halt();
        if(!paused)run();
        return;
      }
      halt();paused=true;control.textContent='Retry';displayInfo('Unable to play this passage.');
    };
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
