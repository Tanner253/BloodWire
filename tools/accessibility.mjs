import axe from 'axe-core'
import assert from 'node:assert/strict'

// Test-only dependency. Never inject test scripts into a live site.
export async function audit(page,name){
  assert.ok(['localhost','127.0.0.1'].includes(new URL(page.url()).hostname))
  if(!await page.evaluate(()=>!!window.axe))await page.evaluate(axe.source)
  const violations=await page.evaluate(async()=>{
    await document.fonts.ready
    const result=await window.axe.run(document,{
      runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']},
      resultTypes:['violations']
    })
    return result.violations.map(issue=>({
      id:issue.id,count:issue.nodes.length,example:issue.nodes[0].target.join(' '),
      detail:issue.nodes[0].failureSummary
    }))
  })
  assert.deepEqual(violations,[],name+' accessibility violations '+JSON.stringify(violations))
  console.log('PASS · axe · '+name)
}
