import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {requireThat} from './security.mjs'

// Never forward spawn arguments, paths, stdout or stderr into diagnostics.
export function keyProcessCode(p){
  if(p.error){
    const code=p.error.code
    return ['EPERM','EACCES','ENOENT','ETIMEDOUT','ENOBUFS'].includes(code)?
      'key_spawn_'+code:'key_spawn_failed'
  }
  if(p.signal)return 'key_interrupted'
  if(p.status!==0)return 'key_unavailable'
  return null
}

// Only a generated synthetic database key crosses the private pipes.
// Do not put keys in command arguments, the environment, logs or temp files.
export function localKey(input,protect){
  requireThat(process.platform==='win32'&&Buffer.isBuffer(input)&&
    (protect?input.length===32:input.length>32&&input.length<=4096),'invalid_key')
  const script=`$ErrorActionPreference="Stop"`
  const cmd=script+`; Add-Type -AssemblyName System.Security;
    $b=[Convert]::FromBase64String([Console]::ReadLine())
    $r=[Security.Cryptography.ProtectedData]::METHOD($b,[Text.Encoding]::UTF8.GetBytes("v8-local-d3"),[Security.Cryptography.DataProtectionScope]::CurrentUser)
    [Console]::Write([Convert]::ToBase64String($r))`.replace('METHOD',protect?'Protect':'Unprotect')
  const p=spawnSync(join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe'),
    ['-NoLogo','-NoProfile','-NonInteractive','-Command',cmd],
    {windowsHide:true,timeout:8000,maxBuffer:8192,input:input.toString('base64')+'\n'})
  try{
    const failure=keyProcessCode(p)
    if(failure)throw Error(failure)
    const result=Buffer.from(p.stdout.toString('ascii'),'base64')
    requireThat(protect?result.length>32&&result.length<=4096:result.length===32,'invalid_key')
    return result
  }finally{p.stdout?.fill(0);p.stderr?.fill(0)}
}
