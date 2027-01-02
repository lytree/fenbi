import {expect,it} from 'vitest'
import {blankQuestion} from '../store'
import {acceptsLongTextEdit,frozenWritingWordReview,longTextRulesFor,longTextStatus,paperTextConfigFrom} from '../shared/domain/longText'
const q=()=>({...blankQuestion('subjective'),subject:'英语',responseSpec:{kind:'longText',taskKind:'essay',countUnit:'words',minChars:5,maxChars:8,hardMax:false}})
it('frozen count and explicit range uses existing English word semantics, including contraction and hyphen',()=>{
 expect(frozenWritingWordReview(q(),"don't stop well-known")).toContain('实际词数 3 词');expect(frozenWritingWordReview(q(),"don't stop well-known")).toContain('距最低还差 2 词');expect(frozenWritingWordReview(q(),'one two three four five')).toContain('符合词数范围');expect(frozenWritingWordReview(q(),'one two three four five six seven eight nine')).toContain('超出上限 1 词');expect(frozenWritingWordReview(q(),'')).toContain('未作答')
})
it('old and non-essay configuration is not guessed; locally inherited hard maximum and explicit soft maximum still work',()=>{
 const x=q(),paper=paperTextConfigFrom({countUnit:'words',hardMax:true});expect(frozenWritingWordReview({...x,responseSpec:{kind:'longText',taskKind:'essay',minChars:5,maxChars:8}},'one two')).toBeNull();expect(frozenWritingWordReview({...x,responseSpec:{...x.responseSpec,taskKind:'translation'}},'one two')).toBeNull();const soft=longTextRulesFor(x,paper);expect(soft.hardMax).toBe(false);expect(acceptsLongTextEdit('', 'one two three four five six seven eight nine',soft)).toBe(true);const hard=longTextRulesFor({...x,responseSpec:{...x.responseSpec,hardMax:undefined}},paper);expect(hard.hardMax).toBe(true);expect(acceptsLongTextEdit('one two','one two three four five six seven eight nine',hard)).toBe(false);expect(longTextStatus(hard,'one two').count).toBe(2)
})
