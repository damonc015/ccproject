import { USE_COLLAB_SERVER, USE_LOCAL_API } from '../config';

export function LocalNotice() {
  if (!USE_LOCAL_API) return null;
  return (
    <div className="banner">
      {USE_COLLAB_SERVER
        ? 'Local demo: edits are saved and shared live, but code execution is simulated.'
        : 'Local demo: edits are saved, but live collaboration and code execution are simulated.'}
    </div>
  );
}
