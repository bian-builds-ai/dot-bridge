import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {randomBytes} from 'node:crypto'
import {spawn} from 'node:child_process'
import {restore,saved,erase,journal} from './device.mjs'
import {controller} from './controller.mjs'
const open=target=>spawn('explorer.exe',[target],{windowsHide:true,stdio:'ignore'}).unref()
try{
 if(!saved()){
  console.log('Open guide.html')
  open(new URL('./guide.html',import.meta.url).href)
 }else{
  const d=restore(),act=controller(d,journal,erase)
  const nonce=randomBytes(24).toString('hex')
  const html=readFileSync(new URL('./panel.html',import.meta.url),'utf8')
    .replaceAll('NONCE',nonce).replaceAll('SITE_URL',d.url).replaceAll('DEVICE_FP',d.fp)
  const host='127.0.0.1:48613',origin='http://'+host
  const server=createServer({requestTimeout:5000,headersTimeout:5000},async(req,res)=>{
   res.setHeader('Cache-Control','no-store')
   res.setHeader('Referrer-Policy','no-referrer')
   res.setHeader('X-Content-Type-Options','nosniff')
   res.setHeader('Content-Security-Policy',"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'")
   const reject=()=>res.writeHead(403).end()
   if(req.headers.host!==host||req.headers['sec-fetch-site']==='cross-site')return reject()
   if(req.url==='/'&&req.method==='GET')return res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(html)
   if(req.url!=='/control'||req.method!=='POST'||req.headers.origin!==origin||
      req.headers['x-bridge']!==nonce||req.headers['content-type']!=='application/json'||!(Number(req.headers['content-length'])<=2048))return reject()
   try{
    let body=''
    req.setEncoding('utf8')
    for await(const chunk of req)body+=chunk
    const input=JSON.parse(body)
    const x=input.op==='exit'?{phase:'exit'}:await act(input)
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(x))
    if(['cleared','closed','exit'].includes(x.phase))server.close()
   }catch{reject()}
  })
  server.on('error',()=>{console.log('Panel port unavailable. Close the previous window first.');process.exitCode=1})
  server.listen(48613,'127.0.0.1',()=>{
   console.log(origin)
   if(!process.argv.includes('--no-open'))open(origin)
  })
 }
}catch{console.log('Cannot unlock. See guide.html.');process.exitCode=1}
