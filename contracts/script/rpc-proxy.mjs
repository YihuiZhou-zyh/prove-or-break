// Local JSON-RPC proxy for deploying to chain 945 through the public node: node script/rpc-proxy.mjs, then use http://127.0.0.1:9459
// It answers repeated reads from a short cache, sends at most one HTTP request per second and waits when told to (429).
import http from 'node:http'; const UP='https://test.chain.opentensor.ai', GAP=+process.env.GAP_MS||1000;
const ttl={eth_chainId:1e9,net_version:1e9,eth_gasPrice:30000,eth_maxPriorityFeePerGas:30000,eth_feeHistory:12000,eth_blockNumber:4000,eth_getBlockByNumber:4000,eth_getTransactionReceipt:4000,eth_getTransactionByHash:4000,eth_getCode:4000};
const cache=new Map(), flying=new Map(); let next=0,hold=0,n=0,limited=0; const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const queue=[]; let busy=false;
function up(body){return new Promise((ok,no)=>{queue.push({body,ok,no,tries:0});pump();});}
// At most one HTTP request per GAP; everything that is waiting goes out together as one JSON-RPC batch.
async function pump(){if(busy)return;busy=true;try{while(queue.length){const w=Math.max(next,hold)-Date.now();if(w>0){await sleep(w);continue;}
 const part=queue.splice(0,15);next=Date.now()+GAP;n++;let res,j;
 try{res=await fetch(UP,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(part.map((x,i)=>({...x.body,jsonrpc:'2.0',id:i+1}))),signal:AbortSignal.timeout(25000)});j=await res.json();}
 catch(e){for(const x of part){if(x.body.method==='eth_sendRawTransaction'||++x.tries>3)x.no(e);else queue.push(x);}continue;}
 if(res.status===429){limited++;const s=j.retry_after_seconds??60;hold=Date.now()+1000*(s+2);console.log(new Date().toISOString(),'429, waiting',s);queue.unshift(...part);continue;}
 const by=new Map((Array.isArray(j)?j:[j]).map(r=>[r.id,r]));
 part.forEach((x,i)=>{const r=by.get(i+1);if(!r){x.no(new Error('no answer: '+JSON.stringify(j).slice(0,200)));return;}
  // 945 blocks have no mixHash, which alloy requires; without it forge retries four times a second
  if(r.result&&/^eth_getBlockBy/.test(x.body.method)){r.result.mixHash??='0x'+'0'.repeat(64);r.result.nonce??='0x0000000000000000';}x.ok(r);});
}}finally{busy=false;}}
async function one(q){const k=q.method+JSON.stringify(q.params??[]),t=ttl[q.method],c=cache.get(k);if(t&&c&&c.at+t>Date.now())return {...c.v,id:q.id};
 if(q.method==='eth_sendRawTransaction')return {...await up({...q,id:1}),id:q.id}; let p=flying.get(k);if(!p){p=up({...q,jsonrpc:'2.0',id:1}).finally(()=>flying.delete(k));flying.set(k,p);}
 const v=await p;if(t&&!v.error)cache.set(k,{at:Date.now(),v});if(cache.size>3000)cache.clear();return {...v,id:q.id};}
http.createServer((rq,rs)=>{let b='';rq.on('data',d=>b+=d);rq.on('end',async()=>{try{if(rq.method==='GET'){rs.end(JSON.stringify({n,limited}));return;}const q=JSON.parse(b);const o=Array.isArray(q)?await Promise.all(q.map(one)):await one(q);rs.setHeader('content-type','application/json');rs.end(JSON.stringify(o));}catch(e){rs.statusCode=502;rs.end(JSON.stringify({error:String(e.message)}));}});}).listen(9459,'127.0.0.1',()=>console.log('ready'));
