export default {
  id: 'muse',
  label: 'Muse 视频',
  version: '1.0.0',
  readme: '服务端配置 SUB2API_API_KEY。长视频按 10 秒分段生成并拼接，尾段按剩余时长计费。长视频需要 FFmpeg。',
  rules: [],
  models: [{id:'muse-video', label:'Muse Video', type:'video', mode:['text','singleImage'], durationResolutionMap:[{duration:[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60],resolution:['720p','1080p']}]}],
  async generateVideo() { throw new Error('请通过 DSH 工作室中的 Muse 视频节点生成') },
  async resumeTask() { throw new Error('请在原工作室恢复 Muse 视频任务') },
}
