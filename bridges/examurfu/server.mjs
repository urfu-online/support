import http from 'node:http';
import {pathToFileURL} from 'node:url';

const max = 7200000;
const allowed = (s,n) => typeof s === 'string' && s.trim() && Buffer.byteLength(s)<=n && !s.includes('\0');
const file = (filename, mime, data) => ({filename,'mime-type':mime,data:Buffer.from(data).toString('base64')});

export function ticket(input, config) {
  const {Email, Message, Log, Diagnostics, Screenshot} = input ?? {};
  if (!allowed(Email,254) || !/^[^\s<>,;@"\\]+@[^\s<>,;@"\\]+\.[^\s<>,;@"\\]+$/u.test(Email)
      || !allowed(Message,16000) || !allowed(Diagnostics,1024)
      || typeof Log !== 'string' || Buffer.byteLength(Log)>24000) return;
  const attachments=[file('diagnostics.txt','text/plain',Diagnostics)];
  if (Log) attachments.push(file('session.log','text/plain',Log));
  if (Screenshot != null) {
    if (typeof Screenshot !== 'string') return;
    const b=Buffer.from(Screenshot,'base64');
    if (b.length>5242880 || b.toString('base64')!==Screenshot) return;
    const png=b.subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex'));
    if (!png && !b.subarray(0,3).equals(Buffer.from('ffd8ff','hex'))) return;
    attachments.push(file(png?'screen.png':'screen.jpg',png?'image/png':'image/jpeg',b));
  }
  return {
    request: {title:'ExamUrFU — поддержка',group_id:Number(config.ZAMMAD_GROUP_ID),
      customer_id:'guess:'+Email,
      article:{type:'web',sender:'Customer',internal:false,content_type:'text/plain',body:Message}},
    note:{type:'note',sender:'Agent',internal:true,content_type:'text/plain',
      body:'ExamUrFU · Диагностика. Почта указана пользователем без подтверждения.',attachments}
  };
}

export function bridge(config) {
  const base=new URL('/api/v1/tickets',config.ZAMMAD_URL);
  if (!config.ZAMMAD_TOKEN || !/^[1-9]\d*$/.test(config.ZAMMAD_GROUP_ID))
    throw Error('Configure Zammad token and group');
  let active=0, remaining=60, reset=0;
  return http.createServer({requestTimeout:30000},async(req,res)=>{
    const end=(status,body={})=>res.writeHead(status,{'Content-Type':'application/json'}).end(JSON.stringify(body));
    if(req.url==='/health') return end(200);
    if(req.method!=='POST'||req.url!=='/bridges/examurfu/tickets') return end(404);
    if(req.headers['content-type']!=='application/json') return end(415);
    if(Date.now()>reset){remaining=60;reset=Date.now()+60000;}
    if(active>=6||remaining<=0) return end(429);
    active++;remaining--;
    try {
      let size=0;
      const chunks=[];
      for await(const chunk of req){
        size+=chunk.length;
        if(size>max)return end(413);
        chunks.push(chunk);
      }
      let payload;
      try{payload=ticket(JSON.parse(Buffer.concat(chunks).toString()),config);}catch{return end(400);}
      if(!payload)return end(400);
      const post=(url,data,timeout)=>fetch(url,{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeout),
        headers:{Authorization:'Token token='+config.ZAMMAD_TOKEN,'Content-Type':'application/json'},
        body:JSON.stringify(data)});
      const response=await post(base,payload.request,17000);
      if(!response.ok){console.error('Zammad HTTP',response.status);return end(502);}
      const {id,number}=await response.json();
      if(!number)return end(502);
      // Never retry ticket creation if the secondary upload fails.
      let uploaded=false;
      try {
        if(Number.isSafeInteger(id) && id>0){
          const note=await post(new URL('/api/v1/ticket_articles',base),
            {...payload.note,ticket_id:id},10000);
          uploaded=note.ok;
          await note.body?.cancel();
        }
      } catch { /* The customer request already exists. */ }
      if(!uploaded) console.error('ExamUrFU private upload failed for ticket',id);
      end(201,{Number:String(number),AttachmentsSaved:uploaded});
    }catch{end(502);}finally{active--;}
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  bridge(process.env).listen(8080);
