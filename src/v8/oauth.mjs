import {createHash,randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {requireThat} from './security.mjs'

const scopes=['discover','subscribe','read','reply']
const opaque=()=>randomBytes(32).toString('base64url')
const hashVerifier=value=>createHash('sha256').update(value,'ascii').digest('base64url')
const error=(error='invalid_request')=>({status:400,data:{error}})
const success=data=>({status:200,data})
const only=(params,keys)=>Object.keys(params).every(key=>keys.includes(key))
const uriPattern=/^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/[a-zA-Z0-9/_-]+$/

// All mutations, including replay-triggered revocations, run inside the V8 write transaction.
// No passwords, raw codes, refresh tokens, access tokens or PKCE verifiers are stored.
export function createAuthority({db,run,get,c,v,options,atomic,revoke}){
  const {redirectUri,consent}=options
  const match=typeof redirectUri==='string'&&uriPattern.exec(redirectUri)
  requireThat(match&&Number(match[1])<=65535&&typeof consent==='function','invalid_oauth')
  db.exec('CREATE TABLE IF NOT EXISTS oauth_config(slot INTEGER PRIMARY KEY,identity TEXT,port INTEGER);'+
    'CREATE TABLE IF NOT EXISTS oauth_codes(hash TEXT PRIMARY KEY,challenge TEXT,scope TEXT,expires INTEGER,family TEXT);'+
    'CREATE TABLE IF NOT EXISTS oauth_families(id TEXT PRIMARY KEY,scope TEXT,expires INTEGER,generation INTEGER);'+
    'CREATE TABLE IF NOT EXISTS oauth_tokens(hash TEXT PRIMARY KEY,kind TEXT,expires INTEGER,generation INTEGER,'+
    'family TEXT REFERENCES oauth_families(id) ON DELETE CASCADE);'+
    'CREATE INDEX IF NOT EXISTS token_family ON oauth_tokens(family)')
  const identity=v.digest('oauth-v1',redirectUri)
  run('INSERT OR IGNORE INTO oauth_config VALUES(1,?,0)',identity)
  const saved=get('SELECT * FROM oauth_config WHERE slot=1')
  requireThat(saved.identity===identity,'wrong_authority')
  let port=saved.port
  const issuer=()=>'http://127.0.0.1:'+port
  const resource=()=>issuer()+'/mcp'
  const digest=token=>v.digest('oauth-token',issuer(),resource(),token)
  const codeHash=code=>v.digest('code',issuer(),resource(),code)
  const familyEnd=id=>get('SELECT expires FROM oauth_families WHERE id=?',id)?.expires
  const active=id=>familyEnd(id)!=null
  function sweep(now){
    run('DELETE FROM oauth_families WHERE expires<=?',now)
    // A spent code remains a replay marker only while its family exists.
    run('DELETE FROM oauth_codes WHERE (family IS NULL AND expires<=?) OR '+
      '(family IS NOT NULL AND NOT EXISTS (SELECT 1 FROM oauth_families WHERE id=oauth_codes.family))',now)
  }
  function verify(handle,now){
    const row=get("SELECT f.scope,f.id,t.expires FROM oauth_tokens t JOIN oauth_families f ON f.id=t.family "+
      "WHERE t.hash=? AND t.kind='access' AND t.generation=f.generation AND t.expires>?",handle,now)
    if(!row)return null
    // Public issuer/resource were checked at issuance; these are the private V8 route aliases.
    return {issuer:c.issuer,audience:c.audience,client:c.client,subject:c.owner,route:c.route,
      scopes:row.scope.split(' '),expiresAt:row.expires,family:row.id}
  }
  function metadata(path){
    if(path==='/.well-known/oauth-protected-resource/mcp'||path==='/.well-known/oauth-protected-resource'){
      return success({resource:resource(),authorization_servers:[issuer()],scopes_supported:scopes,bearer_methods_supported:['header']})
    }
    return success({issuer:issuer(),authorization_response_iss_parameter_supported:true,
      authorization_endpoint:issuer()+'/authorize',token_endpoint:issuer()+'/token',
      revocation_endpoint:issuer()+'/revoke',response_types_supported:['code'],grant_types_supported:['authorization_code','refresh_token'],
      token_endpoint_auth_methods_supported:['none'],revocation_endpoint_auth_methods_supported:['none'],
      code_challenge_methods_supported:['S256'],scopes_supported:scopes})
  }
  function validate(p){
    if(!only(p,['client_id','redirect_uri','resource','response_type','code_challenge_method','code_challenge','scope','state'])||
       p.code_challenge_method!=='S256'||
       !/^[\w-]{43}$/.test(p.code_challenge??'')||
       Buffer.from(p.code_challenge,'base64url').toString('base64url')!==p.code_challenge)return error()
    if(p.response_type!=='code')return error(p.response_type?'unsupported_response_type':'invalid_request')
    if(p.resource!==resource())return error('invalid_target')
    const requested=(p.scope??'').split(' ')
    if(!requested.includes('discover')||new Set(requested).size!==requested.length||
       requested.some(s=>!scopes.includes(s)))return error('invalid_scope')
  }
  function authorize(p){
    if(p.client_id!==c.client||p.redirect_uri!==redirectUri||
       !/^[\w.~-]{16,256}$/.test(p.state??''))return error()
    const target=new URL(redirectUri)
    target.searchParams.set('state',p.state)
    target.searchParams.set('iss',issuer())
    const result=()=>({status:302,headers:{Location:target.href}})
    const reject=reason=>{target.searchParams.set('error',reason);return result()}
    const invalid=validate(p)
    if(invalid)return reject(invalid.data.error)
    // Synthetic host must approve this exact request. No SQLite lock spans consent.
    let accepted=false
    try{
      const decision=consent(Object.freeze({...p,owner:c.owner,route:c.route}))
      if(typeof decision?.then==='function')Promise.resolve(decision).catch(()=>{})
      accepted=decision===true
    }catch{}
    if(!accepted)return reject('access_denied')
    return atomic(({now})=>{
      if(get('SELECT count(*) n FROM oauth_codes WHERE family IS NULL').n>=256)return reject('temporarily_unavailable')
      const code=opaque()
      run('INSERT INTO oauth_codes VALUES(?,?,?,?,NULL)',codeHash(code),p.code_challenge,p.scope,now+60000)
      target.searchParams.set('code',code)
      return result()
    })
  }
  function issue(f,now){
    const access=opaque(),refresh=opaque()
    const end=Math.min(now+300000,f.expires)
    for(const [value,kind,until] of [[access,'access',end],[refresh,'refresh',f.expires]]){
      run('INSERT INTO oauth_tokens VALUES(?,?,?,?,?)',digest(value),kind,until,f.generation,f.id)
    }
    return success({token_type:'Bearer',access_token:access,refresh_token:refresh,scope:f.scope,expires_in:Math.floor((end-now)/1000)})
  }
  function exchange(ctx,p){
    const {now,sub}=ctx
    function invalidate(id){
      run('DELETE FROM oauth_families WHERE id=?',id)
      if(sub?.family===id)revoke()
      return error('invalid_grant')
    }
    if(!p.grant_type)return error()
    if(p.client_id!==c.client)return error('invalid_client')
    if(p.resource!==resource())return error('invalid_target')
    const common=['client_id','resource','grant_type']
    if(p.grant_type==='authorization_code'){
      if(!only(p,[...common,'code','redirect_uri','code_verifier'])||
         (p.redirect_uri!==undefined&&p.redirect_uri!==redirectUri)||!p.code||
         !/^[\w.~\-]{43,128}$/.test(p.code_verifier??''))return error()
      const hash=codeHash(p.code)
      const code=get('SELECT * FROM oauth_codes WHERE hash=?',hash)
      if(!code||!timingSafeEqual(Buffer.from(code.challenge),Buffer.from(hashVerifier(p.code_verifier))))return error('invalid_grant')
      if(code.family)return invalidate(code.family)
      if(get('SELECT count(*) n FROM oauth_families').n>=128)return error('temporarily_unavailable')
      const f={id:randomUUID(),scope:code.scope,expires:now+86400000,generation:0}
      run('INSERT INTO oauth_families VALUES(?,?,?,?)',f.id,f.scope,f.expires,0)
      run('UPDATE oauth_codes SET family=? WHERE hash=?',f.id,hash)
      return issue(f,now)
    }
    if(p.grant_type!=='refresh_token')return error('unsupported_grant_type')
    if(!only(p,[...common,'refresh_token','scope'])||!p.refresh_token)return error()
    const token=get("SELECT * FROM oauth_tokens WHERE hash=? AND kind='refresh'",digest(p.refresh_token))
    if(!token)return error('invalid_grant')
    const f=get('SELECT * FROM oauth_families WHERE id=?',token.family)
    if(!f||f.generation!==token.generation||f.generation>=512)return invalidate(token.family)
    if(p.scope!==undefined&&p.scope!==f.scope)return error('invalid_scope')
    f.generation++
    run('UPDATE oauth_families SET generation=? WHERE id=?',f.generation,f.id)
    return issue(f,now)
  }
  function revokeToken({sub},p){
    if(p.client_id!==c.client||!p.token||!only(p,['client_id','token','token_type_hint']))return error()
    const token=get('SELECT family FROM oauth_tokens WHERE hash=?',digest(p.token))
    if(token){
      run('DELETE FROM oauth_families WHERE id=?',token.family)
      if(sub?.family===token.family)revoke()
    }
    return success(undefined)
  }
  const transport=Object.freeze({
    get port(){return port},
    bind(actual){
      atomic(()=>{
        requireThat(Number(match[1])!==actual,'redirect_collision')
        run('UPDATE oauth_config SET port=? WHERE slot=1 AND port=0',actual)
        requireThat(get('SELECT port FROM oauth_config WHERE slot=1').port===actual,'wrong_origin')
      })
      port=actual
    },
    authenticate:digest,metadata,authorize,
    invalidSessions:sessions=>atomic(({now})=>Array.from(sessions)
      .filter(([,session])=>!verify(session.grant,now)).map(([id])=>id)),
    token:p=>atomic(ctx=>exchange(ctx,p)),
    revoke:p=>atomic(ctx=>revokeToken(ctx,p))
  })
  return {active,familyEnd,sweep,verify,transport}
}
