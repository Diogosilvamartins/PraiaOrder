import { StationBoard } from '../station-board'

export default function Bar({ params }: { params: Promise<{ establishmentId: string }> }) {
  return <StationBoard params={params} station="bar" />
}
