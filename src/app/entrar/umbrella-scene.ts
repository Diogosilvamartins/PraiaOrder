import {
  AmbientLight, BufferAttribute, CircleGeometry, Color, ConeGeometry, DirectionalLight, Group,
  Mesh, MeshBasicMaterial, MeshLambertMaterial, OrthographicCamera, Scene, SphereGeometry, WebGLRenderer,
} from 'three'

const RED = '#c8102e'
const WHITE = '#ffffff'
const SEGMENTS = 12
/** Metade do lado visível, com o guarda-sol de raio 1. A folga é a mesma do `-inset-[15%]` em beach.tsx. */
const HALF = 1.3
const REST_TILT = 0.22
const OPENING_MS = 1600

/** Desenha o guarda-sol visto de cima. Só redesenha na abertura, ao mudar o tamanho e ao mover o ponteiro. */
export function mountUmbrella(canvas: HTMLCanvasElement, pointerArea: HTMLElement): () => void {
  const renderer = new WebGLRenderer({ canvas, alpha: true, antialias: true })
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))

  const scene = new Scene()
  const camera = new OrthographicCamera(-HALF, HALF, HALF, -HALF, 0.1, 10)
  camera.position.set(0, 4, 0)
  camera.up.set(0, 0, -1)
  camera.lookAt(0, 0, 0)

  const sun = new DirectionalLight(WHITE, 1.6)
  sun.position.set(-2, 3, -1.5)
  scene.add(sun, new AmbientLight(WHITE, 1.9))

  const cone = new ConeGeometry(1, 0.45, SEGMENTS, 1, true).toNonIndexed()
  const vertices = cone.getAttribute('position').count
  const colors = new Float32Array(vertices * 3)
  for (let i = 0; i < vertices; i++) new Color(Math.floor(i / 3) % 2 ? WHITE : RED).toArray(colors, i * 3)
  cone.setAttribute('color', new BufferAttribute(colors, 3))
  cone.computeVertexNormals()
  const canopyMaterial = new MeshLambertMaterial({ vertexColors: true, flatShading: true })

  const knob = new SphereGeometry(0.07, 16, 12)
  const black = new MeshBasicMaterial({ color: '#000000' })
  const tip = new Mesh(knob, black)
  tip.position.y = 0.25
  const umbrella = new Group()
  umbrella.add(new Mesh(cone, canopyMaterial), tip)

  const disc = new CircleGeometry(1, SEGMENTS)
  const shade = new MeshBasicMaterial({ color: '#7a5a1e', transparent: true, opacity: 0.35 })
  const shadow = new Mesh(disc, shade)
  shadow.rotation.x = -Math.PI / 2
  shadow.position.set(0.2, -0.5, 0.22)
  scene.add(shadow, umbrella)

  let pointerX = 0
  let pointerY = 0
  let progress = 0
  let frame = 0
  let start: number | undefined

  function draw() {
    const rest = 1 - (1 - progress) ** 3
    umbrella.rotation.set(REST_TILT + (1 - rest) * 0.6 + pointerY * 0.18, -(1 - rest) * 2.2, -pointerX * 0.18)
    renderer.render(scene, camera)
    canvas.dataset.ready = ''
  }
  function animate(now: number) {
    start ??= now
    progress = Math.min(1, (now - start) / OPENING_MS)
    draw()
    if (progress < 1) frame = requestAnimationFrame(animate)
  }
  function move(event: PointerEvent) {
    const box = pointerArea.getBoundingClientRect()
    pointerX = ((event.clientX - box.left) / box.width) * 2 - 1
    pointerY = ((event.clientY - box.top) / box.height) * 2 - 1
    if (progress === 1) draw()
  }
  const resize = new ResizeObserver(() => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false)
    draw()
  })

  resize.observe(canvas)
  pointerArea.addEventListener('pointermove', move)
  frame = requestAnimationFrame(animate)

  return () => {
    cancelAnimationFrame(frame)
    resize.disconnect()
    pointerArea.removeEventListener('pointermove', move)
    for (const item of [cone, knob, disc, canopyMaterial, black, shade]) item.dispose()
    renderer.dispose()
  }
}
