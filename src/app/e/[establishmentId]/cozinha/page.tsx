import { StationBoard } from '../station-board'

export default function Kitchen({ params }: { params: Promise<{ establishmentId: string }> }) {
  return <StationBoard params={params} station="kitchen" />
}
