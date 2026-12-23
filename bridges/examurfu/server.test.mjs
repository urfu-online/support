import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {bridge} from './server.mjs';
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
    const data=JSON.parse(body);
    if(req.url==='/api/v1/tickets'){
      assert.equal(data.customer_id,'guess:a@example.org');
      assert.deepEqual(data.article,{type:'web',sender:'Customer',internal:false,content_type:'text/plain',body:'help'});
      return res.end('{"id":42,"number":"78"}');
    }
    assert.equal(req.url,'/api/v1/ticket_articles');
    assert.equal(data.ticket_id,42);
    assert.equal(data.internal,true);
    assert.equal(data.attachments.length,3);
    res.writeHead(calls===2?201:500).end('{}');
  }));
  const url=await listen(bridge({ZAMMAD_URL,ZAMMAD_TOKEN:'test',ZAMMAD_GROUP_ID:1}));
  const send=data=>fetch(url+'/bridges/examurfu/tickets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)});
  const sample={Email:'a@example.org',Message:'help',Diagnostics:'OS',Log:'launch',Screenshot:'iVBORw0KGgo='};
  assert.equal((await send({...sample,Email:'bad'})).status,400);
  assert.equal((await send({...sample,Screenshot:'bad'})).status,400);
  assert.deepEqual(await (await send(sample)).json(),{Number:'78',AttachmentsSaved:true});
  assert.deepEqual(await (await send(sample)).json(),{Number:'78',AttachmentsSaved:false});
  assert.equal(calls,4);
});
