"""Worker externo: `python -m app.worker`. Toma runs y construcciones de zona de la cola (PostgreSQL).

La API con `APP_WORKER_MODE=external` solo encola. Este proceso necesita la misma base, `APP_DATA_DIR`,
`APP_CITY_DIR` y `APP_SUMO_ROOT` (volúmenes compartidos) que la API.
"""

import logging
import signal
import threading

from app.config import get_settings
from app.runtime import build_runtime

log = logging.getLogger("app.worker")


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    settings = get_settings()
    runtime = build_runtime(settings)
    # Colgados de un worker muerto: solo los que llevan más de job_stale_s sin latido (otro worker vivo los renueva).
    stale = runtime.queue.recover_stale(settings.job_stale_s)
    if stale:
        runtime.zone_service.fail_interrupted(stale)
    worker = runtime.start_worker()
    log.info("Worker %s listo (%s slots)", worker.worker_id, settings.worker_slots)

    stop = threading.Event()
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda *_: stop.set())
    stop.wait()
    log.info("Worker detenido")
    runtime.shutdown()


if __name__ == "__main__":
    main()
