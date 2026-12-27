import http from 'node:http';
import {pathToFileURL} from 'node:url';

const max = 18*1024*1024;
const allowed = (s,n) => typeof s === 'string' && s.trim() && Buffer.byteLength(s)<=n && !s.includes('\0');
const file = (filename, mime, data) => ({filename,'mime-type':mime,data:Buffer.from(data).toString('base64')});

// All mail headers must be a single bare address. Never accept recipient overrides.
function singleAddress(value) {
  return allowed(value,254) && !/[\x00-\x20\x7f<>,;:"()\\]/u.test(value)
    && /^[^@\s]+@[^@\s.]+(?:\.[^@\s.]+)+$/u.test(value);
}
function supportMailbox(config) {
  const mailbox=config.EXAMURFU_SUPPORT_EMAIL ?? 'courses.openedu@urfu.ru';
  if (!singleAddress(mailbox)) throw Error('Invalid EXAMURFU_SUPPORT_EMAIL');
  return mailbox;
}

// Accept the narrow ZIP layout emitted by Go archive/zip. Never extract uploads.
function validArchive(data) {
  if(typeof data!=='string') return false;
  const b=Buffer.from(data,'base64');
  if(b.length<22 || b.length>8*1024*1024 || b.toString('base64')!==data) return false;
  const end=b.length-22;
  if(b.readUInt32LE(end)!==0x06054b50 || b.readUInt16LE(end+20)!==0) return false;
  const count=b.readUInt16LE(end+10);
  if(count!==1 && count!==2) return false;
  let pos=b.readUInt32LE(end+16), local=0;
  const directory=pos;
  for(const name of count===1?['diagnostics.txt']:['session.log','diagnostics.txt']){
    if(pos+46+name.length>end || b.readUInt32LE(pos)!==0x02014b50 ||
       b.readUInt32LE(pos+42)!==local || local+30+name.length>directory ||
       b.readUInt32LE(local)!==0x04034b50) return false;
    const size=b.readUInt32LE(pos+24);
    if(!size || size>(name==='session.log'?128*1024*1024:4096)) return false;
    for(const [offset,len,start] of [[pos,28,46],[local,26,30]]){
      if(b.readUInt16LE(offset+len)!==name.length ||
         b.toString('utf8',offset+start,offset+start+name.length)!==name ||
         b.readUInt16LE(offset+len+2)!==0) return false;
    }
    if(b.readUInt16LE(local+6)!==8 || b.readUInt16LE(local+8)!==8 ||
       b.readUInt16LE(pos+8)!==8 || b.readUInt16LE(pos+10)!==8) return false;
    local+=30+name.length+b.readUInt32LE(pos+20);
    if(local+16>directory || b.readUInt32LE(local)!==0x08074b50 ||
       !b.subarray(local+4,local+16).equals(b.subarray(pos+16,pos+28))) return false;
    local+=16;
    pos+=46+name.length;
  }
  return local===directory && pos===end;
}

export function ticket(input, config) {
  const {Email, Message, Log, Diagnostics, Screenshot} = input ?? {};
  const mailbox=supportMailbox(config);
  if (!singleAddress(Email) || Email.toLowerCase()===mailbox.toLowerCase()
      || !allowed(Message,16000)) return;
  const attachments=[];
  if(input.Archive!=null){
    if(input.SessionLog!=null || Log || Diagnostics || !validArchive(input.Archive)) return;
    attachments.push({filename:'ExamUrFU-diagnostics.zip','mime-type':'application/zip',data:input.Archive});
  } else {
    // Older releases send separate attachments.
    if(!allowed(Diagnostics,1024) || typeof Log!=='string' || Buffer.byteLength(Log)>24000) return;
    attachments.push(file('diagnostics.txt','text/plain',Diagnostics));
    if (input.SessionLog!=null) {
      if (Log || typeof input.SessionLog!=='string' || (input.LogCompressed!=null && typeof input.LogCompressed!=='boolean')) return;
      const bytes=Buffer.from(input.SessionLog,'base64');
      if (!bytes.length || bytes.length>8*1024*1024 || bytes.toString('base64')!==input.SessionLog) return;
      if (input.LogCompressed && !bytes.subarray(0,3).equals(Buffer.from('1f8b08','hex'))) return;
      attachments.push({filename:input.LogCompressed?'session.log.gz':'session.log',
        'mime-type':input.LogCompressed?'application/gzip':'text/plain',data:input.SessionLog});
    } else if (Log) attachments.push(file('session.log','text/plain',Log));
  }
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
      article:{type:'email',sender:'Customer',internal:false,
        from:Email,to:mailbox,reply_to:Email,subject:'ExamUrFU — поддержка',
        content_type:'text/plain',body:Message,attachments}}
  };
}

// Never log the upstream body: it may echo ticket contents or credentials.
async function logRejection(response, operation, group) {
  const requestId=response.headers.get('x-request-id') || '';
  const id=/^[a-zA-Z0-9_-]{1,100}$/.test(requestId)?requestId:'-';
  let reason='unknown';
  try {
    const {error}=await response.json();
    if(typeof error==='string'){
      const categories=[
        [/csrf/i,'csrf'],[/token/i,'token'],[/ticket[.]agent/i,'ticket.agent'],
        [/group/i,'group'],[/permission|authorized|access denied/i,'access']
      ];
      reason=categories.find(([pattern])=>pattern.test(error))?.[1] || reason;
    }
  } catch { /* non-JSON upstream response */ }
  console.error('Zammad HTTP',response.status,operation,'group='+group,'request_id='+id,'hint='+reason);
}

function notConfigured(missing) {
  console.error('ExamUrFU bridge disabled: missing required env: '+missing.join(', '));
  return http.createServer({requestTimeout:30000},(_req,res)=>{
    res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({
      ok:false,channel:'examurfu',error:'not_configured',missing}));
  });
}

export function bridge(config) {
  const missing=[];
  if (!config.ZAMMAD_TOKEN) missing.push('EXAMURFU_ZAMMAD_TOKEN');
  if (!/^[1-9]\d*$/.test(config.ZAMMAD_GROUP_ID)) missing.push('EXAMURFU_GROUP_ID');
  try { supportMailbox(config); } catch { missing.push('EXAMURFU_SUPPORT_EMAIL'); }
  let base;
  try { base=new URL('/api/v1/tickets',config.ZAMMAD_URL); } catch { missing.push('ZAMMAD_URL'); }
  if (missing.length) return notConfigured(missing);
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
      if(!response.ok){await logRejection(response,'create_ticket',config.ZAMMAD_GROUP_ID);return end(502);}
      const {id:rawId,number}=await response.json();
      const id=typeof rawId==='string' && /^[1-9][0-9]*$/.test(rawId)?Number(rawId):rawId;
      if(!number)return end(502);
      // Verify the inbound email without creating a second article or retrying the POST.
      let uploaded=false;
      const expected=payload.request.article.attachments;
      let reason='invalid_ticket_id';
      try {
        if(Number.isSafeInteger(id) && id>0){
          const check=await fetch(new URL('/api/v1/ticket_articles/by_ticket/'+id,base),{
            redirect:'error',signal:AbortSignal.timeout(7000),
            headers:{Authorization:'Token token='+config.ZAMMAD_TOKEN}
          });
          if(!check.ok){
            reason='verify_http_'+check.status;
            await logRejection(check,'verify_email',config.ZAMMAD_GROUP_ID);
          } else {
            const articles=await check.json();
            reason='unconfirmed_files';
            const email=Array.isArray(articles) && articles.find(a=>
              Number(a.ticket_id)===id && a.type==='email' && a.sender==='Customer' && a.internal===false);
            uploaded=Array.isArray(email?.attachments) && expected.every(f=>
              email.attachments.some(a=>a.filename===f.filename &&
                Number(a.size)===Buffer.byteLength(f.data,'base64')));
          }
        }
      } catch (error) {
        reason=error.name==='TimeoutError'?'timeout':'transport_or_json';
      }
      const ref=Number.isSafeInteger(id)?id:'unknown';
      const log=expected.find(f=>f.filename.startsWith('session.log'));
      const logBytes=log?Buffer.byteLength(log.data,'base64'):0;
      const archive=expected.find(f=>f.filename==='ExamUrFU-diagnostics.zip');
      const archiveBytes=archive?Buffer.byteLength(archive.data,'base64'):0;
      console.info('ExamUrFU ticket',ref,'expected',expected.length,'log_bytes',logBytes,'archive_bytes',archiveBytes,
        'email_files',uploaded?'confirmed':reason);
      end(201,{Number:String(number),AttachmentsSaved:uploaded,...(archive?{ArchiveBytes:uploaded?archiveBytes:0}:{LogBytes:uploaded?logBytes:0})});
    }catch{end(502);}finally{active--;}
  });
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)
  bridge(process.env).listen(8080);
