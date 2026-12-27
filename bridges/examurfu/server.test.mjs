import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {bridge,ticket} from './server.mjs';
test('intake with a fake Zammad',async t=>{
  let calls=0;
  const listen=server=>{
    server.listen(0,'127.0.0.1');
    t.after(()=>server.close());
    return new Promise(resolve=>server.once('listening',()=>resolve('http://127.0.0.1:'+server.address().port)));
  };
  const ZAMMAD_URL=await listen(http.createServer(async(req,res)=>{
    calls++;

    assert.equal(req.headers.authorization,'Token token=test');
    let body='';
    for await(const part of req)body+=part;

    if(req.url==='/api/v1/tickets'){
      assert.equal(req.method,'POST');
      const data=JSON.parse(body);
      const files=data.article.attachments;
      assert.deepEqual(files.map(f=>f.filename),['diagnostics.txt','session.log','screen.png']);
      assert.deepEqual(files.map(f=>f.data),['T1M=','bGF1bmNo','iVBORw0KGgo=']);
      assert.equal(data.customer_id,'guess:a@example.org');
      assert.deepEqual(data.article,{type:'email',sender:'Customer',internal:false,from:'a@example.org',to:'courses.openedu@urfu.ru',reply_to:'a@example.org',subject:'ExamUrFU — поддержка',content_type:'text/plain',body:'help',attachments:files});
      return res.end('{"id":"42","number":"78"}');
    }
    assert.equal(req.method,'GET');
    assert.equal(req.url,'/api/v1/ticket_articles/by_ticket/42');
    const files=[{filename:'diagnostics.txt',size:'2'},{filename:'session.log',size:6},{filename:'screen.png',size:'8'}];
    res.writeHead(calls===4?500:200).end(JSON.stringify([
      {ticket_id:42,type:'email',sender:'Customer',internal:false,attachments:calls===2?files:[]},
      {ticket_id:42,type:'note',sender:'Agent',internal:true,attachments:files}
    ]));
  }));
  const url=await listen(bridge({ZAMMAD_URL,ZAMMAD_TOKEN:'test',ZAMMAD_GROUP_ID:1}));
  const send=data=>fetch(url+'/bridges/examurfu/tickets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const sample={Email:'a@example.org',Message:'help',Diagnostics:'OS',Log:'launch',Screenshot:'iVBORw0KGgo='};
  assert.equal((await send({...sample,Email:'bad'})).status,400);
  assert.equal((await send({...sample,Screenshot:'bad'})).status,400);
  assert.deepEqual(await (await send(sample)).json(),{Number:'78',AttachmentsSaved:true,LogBytes:6});
  assert.deepEqual(await (await send(sample)).json(),{Number:'78',AttachmentsSaved:false,LogBytes:0});
  assert.deepEqual(await (await send(sample)).json(),{Number:'78',AttachmentsSaved:false,LogBytes:0});
  assert.equal(calls,6);
});

test('403 is correlated without exposing upstream details',async t=>{
  const log=t.mock.method(console,'error',()=>{});
  t.mock.method(globalThis,'fetch',async()=>Response.json({error:'Invalid token PRIVATE'},
    {status:403,headers:{'x-request-id':'req-123'}}));
  const server=bridge({ZAMMAD_URL:'http://localhost',ZAMMAD_TOKEN:'PRIVATE',ZAMMAD_GROUP_ID:7});
  const body=Buffer.from(JSON.stringify({Email:'a@example.org',Message:'help',Diagnostics:'OS',Log:''}));
  const req={method:'POST',url:'/bridges/examurfu/tickets',headers:{'content-type':'application/json'},
    async *[Symbol.asyncIterator](){yield body;}};
  let status;
  await server.listeners('request')[0](req,{writeHead(code){status=code;return this;},end(){}});
  assert.equal(status,502);
  assert.deepEqual(log.mock.calls[0].arguments,['Zammad HTTP',403,'create_ticket','group=7','request_id=req-123','hint=token']);
});

test('missing config serves 503 not_configured instead of crash-loop',async t=>{
  t.mock.method(console,'error',()=>{});
  const server=bridge({});
  server.listen(0,'127.0.0.1');
  t.after(()=>server.close());
  await new Promise(resolve=>server.once('listening',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  for(const [method,path] of [['GET','/health'],['POST','/bridges/examurfu/tickets']]){
    const response=await fetch(base+path,{method});
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{
      ok:false,channel:'examurfu',error:'not_configured',
      missing:['EXAMURFU_ZAMMAD_TOKEN','EXAMURFU_GROUP_ID','ZAMMAD_URL']
    });
  }
});

test('incoming mail has one reply address and fixed server recipient',(t)=>{
  t.mock.method(console,'error',()=>{});
  const config={EXAMURFU_SUPPORT_EMAIL:'support@example.org',ZAMMAD_GROUP_ID:3};
  const data={Email:'student+exam@example.org',Message:'test',Log:'',Diagnostics:'OS',
    to:'other@example.org',cc:'other@example.org',sender:'Agent'};
  const {request,note}=ticket(data,config);
  assert.equal(request.customer_id,'guess:'+data.Email);
  assert.equal(request.article.from,data.Email);
  assert.equal(request.article.reply_to,data.Email);
  assert.equal(request.article.to,config.EXAMURFU_SUPPORT_EMAIL);
  assert.equal(request.article.sender,'Customer');
  assert.equal(request.article.cc,undefined);
  assert.deepEqual(request.article.attachments.map(f=>f.filename),['diagnostics.txt']);
  assert.equal(note,undefined);
  for(const Email of ['a@example.org\r\nBcc:b@example.org','a@example.org,b@example.org',
    'SUPPORT@example.org','Name <a@example.org>','a@example.org\0']){
    assert.equal(ticket({...data,Email},config),undefined);
  }
  const invalidMailbox=bridge({...config,ZAMMAD_TOKEN:'test',ZAMMAD_URL:'http://localhost',
    EXAMURFU_SUPPORT_EMAIL:'invalid'});
  let disabledStatus;
  let disabledBody;
  invalidMailbox.listeners('request')[0]({method:'GET',url:'/health'},{
    writeHead(status){disabledStatus=status;return this;},
    end(body){disabledBody=JSON.parse(body);}
  });
  assert.equal(disabledStatus,503);
  assert.deepEqual(disabledBody.missing,['EXAMURFU_SUPPORT_EMAIL']);
});

test('full log bytes survive encoding alongside screenshot and diagnostics',async()=>{
  const config={ZAMMAD_GROUP_ID:1};
  const bytes=Buffer.alloc(600000,255);
  const input={Email:'student@example.org',Message:'help',Diagnostics:'OS',Log:'',
    SessionLog:bytes.toString('base64'),Screenshot:'iVBORw0KGgo='};
  const files=ticket(input,config).request.article.attachments;
  assert.equal(files.length,3);
  assert.equal(files[1].filename,'session.log');
  assert.deepEqual(Buffer.from(files[1].data,'base64'),bytes);
  assert.equal(ticket({...input,Log:'duplicate'},config),undefined);
  assert.equal(ticket({...input,LogCompressed:true},config),undefined);
  const {gzipSync}=await import('node:zlib');
  const zipped=gzipSync(bytes).toString('base64');
  const f=ticket({...input,SessionLog:zipped,LogCompressed:true},config).request.article.attachments[1];
  assert.equal(f.filename,'session.log.gz');
  assert.equal(f.data,zipped);
});

// Generated by the agent's helpArchive with a synthetic session.log.
test('Go ZIP is attached once, with screenshot separate',async t=>{
  const Archive='UEsDBBQACAAIAAAAAAAAAAAAAAAAAAAAAAALAAAAc2Vzc2lvbi5sb2cqTswtyEkFBAAA//9QSwcIw3YL8QwAAAAGAAAAUEsDBBQACAAIAAAAAAAAAAAAAAAAAAAAAAAPAAAAZGlhZ25vc3RpY3MudHh0SslMTM/LLy7JTC7mKk4tLs7Mz9PLyU9XyM/mAgQAAP//UEsHCEOReiUhAAAAGwAAAFBLAQIUABQACAAIAAAAAADDdgvxDAAAAAYAAAALAAAAAAAAAAAAAAAAAAAAAABzZXNzaW9uLmxvZ1BLAQIUABQACAAIAAAAAABDkXolIQAAABsAAAAPAAAAAAAAAAAAAAAAAEUAAABkaWFnbm9zdGljcy50eHRQSwUGAAAAAAIAAgB2AAAAowAAAAAA';
  const config={ZAMMAD_GROUP_ID:1};
  const input={Email:'user@example.org',Message:'test',Archive,Screenshot:'iVBORw0KGgo='};
  const files=ticket(input,config).request.article.attachments;
  assert.deepEqual(files.map(f=>f.filename),['ExamUrFU-diagnostics.zip','screen.png']);
  assert.equal(files[0].data,Archive);
  assert.equal(files[0]['mime-type'],'application/zip');
  assert.equal(ticket({...input,Archive:'UEsDBA=='},config),undefined);
  assert.equal(ticket({...input,Diagnostics:'extra'},config),undefined);
  const size=Buffer.byteLength(Archive,'base64');
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    if(opts.method==='POST'){
      assert.deepEqual(JSON.parse(opts.body).article.attachments,files);
      return Response.json({id:42,number:'78'});
    }
    return Response.json([{ticket_id:42,type:'email',sender:'Customer',internal:false,
      attachments:files.map(f=>({filename:f.filename,size:Buffer.byteLength(f.data,'base64')}))}]);
  });
  const server=bridge({...config,ZAMMAD_TOKEN:'test',ZAMMAD_URL:'http://localhost'});
  const req={method:'POST',url:'/bridges/examurfu/tickets',headers:{'content-type':'application/json'},
    async *[Symbol.asyncIterator](){yield Buffer.from(JSON.stringify(input));}};
  let reply;
  await server.listeners('request')[0](req,{writeHead(){return this;},end(body){reply=JSON.parse(body);}});
  assert.deepEqual(reply,{Number:'78',AttachmentsSaved:true,ArchiveBytes:size});
  const bad=Buffer.from(Archive,'base64');
  bad.write('../evil.log',30);
  assert.equal(ticket({...input,Archive:bad.toString('base64')},config),undefined);
});
