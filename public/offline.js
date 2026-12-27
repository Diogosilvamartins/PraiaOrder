// Volta sozinha: pergunta ao servidor de tempos em tempos, porque o aviso de "conectado" do celular falha com sinal fraco.
const again = () => fetch('/manifest.webmanifest', { cache: 'no-store' }).then((r) => r.ok && location.reload()).catch(() => {})
addEventListener('online', again)
setInterval(again, 5000)
