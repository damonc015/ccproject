import { USE_COLLAB_SERVER, USE_LOCAL_API } from '../config';

export function LocalNotice() {
  if (!USE_LOCAL_API) return null;
  return (
    <div className="bg-warn-bg px-4 py-1.5 text-[13px] text-warn">
      {USE_COLLAB_SERVER
        ? 'Local demo: edits are saved and shared live, but code execution is simulated.'
        : 'Local demo: edits are saved, but live collaboration and code execution are simulated.'}
    </div>
  );
}
