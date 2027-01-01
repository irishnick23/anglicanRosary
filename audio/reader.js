import {PocketTTS,encodeWav,configureRuntime} from './voice-lib.js';
const base='https://huggingface.co/thewh1teagle/pocket-tts-onnx/resolve/110f5251188e9407b4f724acdd8b0dfd0b20692a/en/';
const ort='https://cdn.jsdelivr.net/npm/onnxruntime-web@1.29.0/dist/';
configureRuntime({threads:1,ortWasmUrl:ort});
const report=message=>postMessage({message});
async function asset(file, size, digest){
  const url=base+file;
  let store,hit;
  try {store=await caches.open('office-model-v1'); hit=await store.match(url)} catch {}
  if(hit) return hit.arrayBuffer();
  const r=await fetch(url);
  if(!r.ok) throw Error('Model download failed');
  const bytes=new Uint8Array(size);
  const reader=r.body.getReader();
  let offset=0,last=-1;
  while(true){
    const {value,done}=await reader.read();
    if(done)break;
    bytes.set(value,offset);offset+=value.length;
    const percent=Math.floor(100*offset/size);
    if(size>1e7&&percent!==last){report('Downloading Anselm · '+percent+'%');last=percent}
  }
  const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  if(hash!==digest)throw Error('Incomplete download');
  try{await store?.put(url,new Response(bytes))}catch{}
  return bytes.buffer;
}
let model,voice;
async function load(){
  report('Loading Anselm…');
  const ref=await fetch('./anselm-pulpit.bin');
  if(!ref.ok)throw Error('Voice unavailable');
  voice=new Float32Array(await ref.arrayBuffer());
  if(voice.length!==116*1024)throw Error('Incomplete voice');
  const assets=JSON.parse(new TextDecoder().decode(await asset('assets.json',1654421,'82db670c52c35d0dd9440339af0a02269b8e19f9531c97673b0f2244d37a9b23')));
  const graph=await asset('model.onnx',176992315,'010c6701d007277e6b37440b909de098200802fddbe70f74e890763b5dd43745');
  report('Preparing Anselm…');
  model=await PocketTTS.create(graph,assets);
}
onmessage=async ({data:{id,text}})=>{
  try{
    if(!model)await load();
    report('Preparing reading…');
    const pcm=await model.speak({text,voice,temperature:0.24,seed:761});
    if(pcm.length<1000)throw Error('No speech');
    let peak=0,total=0;
    for(const v of pcm){peak=Math.max(peak,Math.abs(v));total+=v*v}
    if(!(peak>0.001))throw Error('Invalid speech');
    const scale=Math.min(.96/peak,.094/Math.sqrt(total/pcm.length));
    for(let i=0;i<pcm.length;i++)pcm[i]*=scale;
    const wav=encodeWav(pcm,24000);
    postMessage({id,wav},[wav.buffer]);
  }catch(err){postMessage({id,error:String(err)})}
};
