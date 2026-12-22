// Reject obvious sensitive strings in either direction. This cannot detect every secret.
export function allowed(t,n){
 return typeof t==='string'&&t.trim().length>0&&t.length<=n&&
 !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e]|\[CQ:|https?:|密码|口令|验证码|令牌|密钥|银行卡|身份证|私钥|cookie|bearer|password|token|api[ _-]?key|sk-[\w-]+|(?:\d[ -]?){6}|[a-zA-Z0-9_=-]{28,}/iu.test(t)
}
export function windowFor(t,waiting){
 return waiting?4500:/[?？。！!]$/u.test(t.trim())?900:2800
}
