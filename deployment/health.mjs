// Check the loopback listener with the deployment hostname and normal TLS validation.
import {get} from 'node:https'
import {isIP} from 'node:net'
import {readFileSync} from 'node:fs'
import {checkServerIdentity, rootCertificates} from 'node:tls'
import {resolve} from 'node:path'

export function check(origin, certificate, port = 9443) {
  const site = new URL(origin)
  const hostname = site.hostname.replace(/^\[|\]$/g,'')
  return new Promise((ok,fail)=>{
    const request = get({
      hostname:'127.0.0.1',port,path:'/health',headers:{Host:site.host},
      servername:isIP(hostname) ? '' : hostname,
      checkServerIdentity:(_local,peer) => checkServerIdentity(hostname,peer),
      ca:[...rootCertificates,readFileSync(certificate)],
      agent:false,timeout:2500,
    },response=>{
      response.resume()
      if (response.statusCode === 200) ok()
      else fail(Error('Unhealthy'))
    })
    request.on('timeout',()=>request.destroy(Error('Timeout')))
    request.on('error',fail)
  })
}

if (resolve(process.argv[1] || '') === import.meta.filename) {
  const origin = process.env.PLAY_ORIGIN || 'https://localhost:9443'
  try { await check(origin,'/run/secrets/certificate') }
  catch { process.exitCode = 1 }
}
