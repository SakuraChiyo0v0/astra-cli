// Windows 的 child.kill() 会直接杀死进程。用父子 IPC 验证同一套信号处理器。
process.once('message', (message) => {
  if (message !== 'test-stop') throw Error('意外的控制消息')
  process.disconnect()
  process.emit('SIGTERM', 'SIGTERM')
})
