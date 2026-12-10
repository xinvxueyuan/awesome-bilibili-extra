'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {checkProject,parseProject} = require('../src/project-status');

const GH='https://github.com/owner/item';
const GF='https://greasyfork.org/zh-CN/scripts/39';
const repo=(extra={})=>({id:217,full_name:'owner/item',private:false,archived:false,disabled:false,...extra});
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'Content-Type':'application/json; charset=utf-8'}});
const redir=(loc,status=301)=>new Response(null,{status,headers:{location:loc}});
const gone=()=>json({message:'Not Found',documentation_url:'https://docs.github.com/rest/repos/repos#get-a-repository'},404);
async function probe(input, responses) {
  const calls=[];
  const result=await checkProject(input,{githubToken:'test-not-a-secret',fetchImpl:async (url,init)=>{
    calls.push({url,init});
    const r=responses[calls.length-1];
    if (!r) throw new Error('unexpected network call');
    return r;
  }});
  assert.equal(calls.length,responses.length,'must request exactly the expected metadata');
  return {result,calls};
}

test('repository metadata, protected endpoints and minimal evidence',async()=>{
  const {result,calls}=await probe(GH,[json(repo({bogus:'untrusted maintainer text'}))]);
  assert.deepEqual(result,{status:'active',source:'github',reason:'public_repository',httpStatus:200,projectId:'217',canonicalUrl:GH});
  assert.equal(calls[0].url,'https://api.github.com/repos/owner/item');
  assert.equal(calls[0].init.method,'GET');
  assert.equal(calls[0].init.redirect,'manual');
  assert.equal(calls[0].init.headers.Authorization,'Bearer test-not-a-secret');
});
test('archived and disabled flags take precedence',async()=>{
  for (const [flags,status] of [[{archived:true},'archived'],[{disabled:true},'disabled'],[{archived:true,disabled:true},'disabled']]) {
    assert.equal((await probe(GH,[json(repo(flags))])).result.status,status);
    assert.equal((await probe(GH,[redir('/repositories/217'),json(repo({...flags,full_name:'new/other'}))])).result.status,status);
  }
});
test('confirm move by permanent GitHub redirect + same numerical repo ID',async()=>{
  const {result,calls}=await probe(GH,[redir('https://api.github.com/repositories/217'),json(repo({full_name:'new/other'}))]);
  assert.equal(result.status,'moved');
  assert.equal(result.canonicalUrl,'https://github.com/new/other');
  assert.equal(calls[1].url,'https://api.github.com/repositories/217');
  assert.equal((await probe(GH,[json(repo({full_name:'Owner/Item'}))])).result.status,'active','case-only is not a move');
  for (const responses of [[redir('/repositories/218'),json(repo({full_name:'new/name'}))],
      [json(repo({full_name:'new/name'}))],[redir('/repositories/217'),gone()],
      [redir('/repositories/217'),redir('/repositories/218')]]) {
    assert.equal((await probe(GH,responses)).result.status,'unknown');
  }
});
test('never follow unchecked hosts/paths/scheme or temporary redirects',async()=>{
  for(const loc of ['https://untrusted.invalid/','//example.org/repositories/217','https://api.github.com@other.invalid/repositories/217',
    'https://api.github.com/repositories/217?token','/repos/another/name','/repositories/217/','/repositories/01']) {
    assert.equal((await probe(GH,[redir(loc)])).result.status,'unknown');
  }
  for(const code of [302,303,307]) assert.equal((await probe(GH,[redir('/repositories/217',code)])).result.status,'unknown');
});
test('do not expose private/internal metadata',async()=>{
  for(const extra of [{private:true},{visibility:'internal'},{visibility:'private'},{private:null},{archived:null},{disabled:null}]){
    const {result}=await probe(GH,[json(repo({...extra,full_name:'private/secret',id:931}))]);
    assert.equal(result.status,'unknown');
    assert.ok(!('canonicalUrl' in result)&&!('projectId' in result));
    assert.ok(!JSON.stringify(result).includes('secret'));
  }
});
test('no contact for an unsupported locator',async()=>{
  for (const input of ['http://github.com/u/r','https://github.com/u/r/issues','https://github.com/u/%2f',GH+'?ref=a',
    'https://github.com:444/u/r','https://foo@github.com/u/r','https://github.com/u/..','https://github.com/u/r\\@example.org',
    'https://github.com/u/r\r\nsecret','https://github.com.example/u/r','https://greasyfork.org/zh-CN/scripts/39/code',
    'http://169.254.169.254/latest/','https://localhost/','file:///etc/hosts','https://greasyfork.org/en/scripts/0',null]) {
    assert.equal((await probe(input,[])).result.status,'unknown',String(input));
  }
  assert.equal(parseProject('https://github.com/GH/Pakku.js/').key,'GH/Pakku.js');
});
test('mark only first-party not-found; never claim deletion on error pages',async()=>{
  assert.equal((await probe(GH,[gone()])).result.status,'not_found');
  for(const code of [401,403,429,450,451,500,502,503,504]){
    assert.equal((await probe(GH,[new Response('not found',{status:code})])).result.status,'unknown');
  }
  assert.equal((await probe(GH,[new Response('<html>not found</html>',{status:404})])).result.status,'unknown');
  assert.equal((await probe(GH,[json({message:'Not Found'},404)])).result.status,'unknown');
  assert.equal((await probe(GH,[new Response('<html>login</html>',{status:200})])).result.status,'unknown');
});
test('one inaccessible repository does not signal provider-wide throttling',async()=>{
  assert.equal((await probe(GH,[json({message:'Repository access blocked'},403)])).result.reason,'access_denied');
  for(const response of [json({message:'You have exceeded a secondary rate limit'},403),
      new Response(null,{status:403,headers:{'X-RateLimit-Remaining':'0'}}),
      new Response(null,{status:429})]) assert.equal((await probe(GH,[response])).result.reason,'rate_limited');
});
test('Greasy Fork checks stable ID and deletion flag; never fetch or expose code URL; no token',async()=>{
  for(const [deleted,status] of [[false,'active'],[true,'disabled']]){
    const {result,calls}=await probe(GF,[json({id:39,deleted,code_url:'https://evil.invalid/foo.user.js',description:'<html>'})]);
    assert.equal(calls[0].url,'https://api.greasyfork.org/en/scripts/39.json');
    assert.equal(calls[0].init.headers.Authorization,undefined);
    assert.equal(result.status,status);
    assert.equal(result.canonicalUrl,'https://greasyfork.org/scripts/39');
    assert.ok(!JSON.stringify(result).includes('evil.invalid'));
  }
  for(const data of [{id:38,deleted:true},{id:39}]) assert.equal((await probe(GF,[json(data)])).result.status,'unknown');
  assert.equal((await probe(GF,[json({error:'Not Found'},404)])).result.status,'not_found');
  assert.equal((await probe(GF,[redir('https://other.invalid')])).result.status,'unknown');
});
test('timeout, truncated / excessive / malformed JSON are not evidence',async()=>{
  const fail=await checkProject(GH,{fetchImpl:async()=>{throw Error('hostname private value');}});
  assert.equal(fail.status,'unknown');assert.ok(!JSON.stringify(fail).includes('private value'));
  for(const response of [json(repo({description:'a'.repeat(300000)})),
      new Response('oops',{headers:{'Content-Type':'application/json'}}),
      new Response('{}',{headers:{'Content-Type':'application/json','Content-Length':'9999999'}}),
      json({id:'217',private:false,full_name:'owner/item',archived:true}),json([]),json(null)]) {
    assert.equal((await probe(GH,[response])).result.status,'unknown');
  }
});

test('require both explicit author markers; ordinary names / descriptions / age alone cannot retire projects',async()=>{
  const fields={id:39, deleted:false, name:'B站防剧透进度条@Deprecated', version:'2.5.12@Deprecated.20220706'};
  for (const version of ['1.0.0@Deprecated', '2.5.12@Deprecated.20240101', fields.version]) {
    assert.equal((await probe(GF,[json({...fields,version})])).result.status,'deprecated',version);
  }
  assert.equal((await probe(GF,[json({...fields,deleted:true})])).result.status,'disabled');
  for(const weaker of [{name:'deprecated API support'},{version:'2.5.12'},
      {name:'@Deprecated is a term'},{version:'2.5.12@DeprecatedUndo'}, {name:null,description:'no longer maintained'}]) {
    assert.equal((await probe(GF,[json({...fields,...weaker})])).result.status,'active');
  }
});
