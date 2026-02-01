import { WorkflowEntrypoint, WorkflowStep, WorkflowEvent } from 'cloudflare:workers';

export class TrialWorkflow extends WorkflowEntrypoint {
  async run(event: WorkflowEvent<{}>, step: WorkflowStep) {
    
    const feedback = await step.do('fetch feedback cluster', async () => {
      const result = await this.env.DB.prepare(
        'SELECT text FROM feedback_items LIMIT 5'
      ).all();
      return result.results.map((r: any) => r.text).join('\n- ');
    });

    const prosecution = await step.do('prosecution argues', async () => {
      const response = await this.env.AI.run('@cf/meta/llama-3-8b-instruct', {
        messages: [{
          role: 'user',
          content: `You are the prosecution in a product trial. Analyze this feedback cluster and argue why this represents a CRITICAL product failure that must be addressed immediately. Focus on: user impact, business risk, competitive threat. Be aggressive but professional. 200 words max.\n\nFeedback:\n- ${feedback}`
        }]
      });
      return response.response;
    });

    const defense = await step.do('defense argues', async () => {
      const response = await this.env.AI.run('@cf/meta/llama-3-8b-instruct', {
        messages: [{
          role: 'user',
          content: `You are the defense in a product trial. Analyze this feedback cluster and argue why this is NOT a critical priority right now. Focus on: resource constraints, alternative workarounds, edge case nature, other priorities. Be pragmatic. 200 words max.\n\nFeedback:\n- ${feedback}`
        }]
      });
      return response.response;
    });

    const verdict = await step.do('record verdict', async () => {
      const priority = prosecution.toLowerCase().includes('security') || 
                      prosecution.toLowerCase().includes('data loss') ? 'CRITICAL' : 'MEDIUM';
      
      const verdictText = `Priority: ${priority}. Session timeout issues affecting multiple channels. Recommend: Implement configurable session duration with user preference.`;
      
      await this.env.DB.prepare(
        'INSERT INTO verdicts (prosecution, defense, verdict) VALUES (?, ?, ?)'
      ).bind(prosecution, defense, verdictText).run();
      
      return verdictText;
    });

    return { prosecution, defense, verdict };
  }
}
