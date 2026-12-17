export default {
  id: 'muse',
  label: 'AISenyu Muse',
  version: '1.1.0',
  readme: '提供 Muse 生图、分段视频和文字配音。服务端配置对应分组的密钥。长视频需要 FFmpeg。',
  rules: [],
  models: [
    { id: 'muse-image', label: 'Muse Image', type: 'image' },
    { id: 'local-tts', label: 'Local TTS 文字配音', type: 'audio', voices: [{ title: '正音新闻男声', voice: 'news_man' }] },
    {id:'muse-video', label:'Muse Video', type:'video', mode:['text','singleImage'], durationResolutionMap:[{duration:[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60],resolution:['720p','1080p']}] },
  ],
  async generateImage() { throw new Error('请通过 DSH 工作室的生图节点生成') },
  async generateAudio() { throw new Error('请通过 DSH 工作室的音频生成节点配音') },
  async generateVideo() { throw new Error('请通过 DSH 工作室中的 Muse 视频节点生成') },
  async resumeTask() { throw new Error('请在原工作室恢复 Muse 视频任务') },
}
