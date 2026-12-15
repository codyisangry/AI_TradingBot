"""Cloud broker feed: the hosted API reads the MT5 DEMO account itself, through MetaApi (no Windows PC, no tunnel).

Runs as the Module 08 worker step ``broker_feed`` (once per worker tick, about once a minute on the hosted API), only
when MARKET_DATA_BACKEND=metaapi, METAAPI_TOKEN and METAAPI_ACCOUNT_ID are set and METAAPI_CLOUD_FEED is on. Each pass:

1. connects (account lookup, DEMO check) - a non-DEMO account stops the pass before anything is read or stored;
2. stores the latest bid/ask of every enabled instrument (``source = "mt5"``: these are the broker's own prices);
3. mirrors the account: a balance/equity snapshot, the deal history and pending orders (as ``sync-account`` does);
4. every COLLECTION_INTERVAL_SECONDS, runs the normal Module 01 collection (specs, candles, validation, storage)
   without the parquet snapshots, because the hosted API's disk is read-only.

It reads only. It cannot place, change or close a trade: the MetaApi gateway sends GET requests on an allowlist of read
paths and nothing else.
"""
from __future__ import annotations

import logging
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Callable

from sqlalchemy import func, select
from sqlalchemy.engine import Engine

from aurum.config import Settings
from aurum.database.connection import session_scope
from aurum.database.models import DataCollectionLog
from aurum.database.repository import Repository

log = logging.getLogger(__name__)


def _utc(t: datetime | None) -> datetime | None:
    if t is None:
        return None
    return t.replace(tzinfo=timezone.utc) if t.tzinfo is None else t.astimezone(timezone.utc)


def enabled(settings: Any) -> bool:
    return (getattr(settings, "market_data_backend", "mt5") == "metaapi" and getattr(settings, "metaapi_cloud_feed", False)
            and getattr(settings, "metaapi_token", None) is not None and bool(getattr(settings, "metaapi_account_id", None)))


class BrokerFeed:
    def __init__(self, engine: Engine, settings: Settings, gateway_factory: Callable[[Settings], Any] | None = None,
                 clock: Callable[[], datetime] | None = None):
        self.engine, self.settings = engine, settings
        self.repo = Repository(engine)
        self.clock = clock or (lambda: datetime.now(timezone.utc))
        if gateway_factory is None:
            from aurum.gateways.metaapi_gateway import MetaApiGateway
            gateway_factory = MetaApiGateway
        self.gateway_factory = gateway_factory

    def _instruments(self) -> list[Any]:
        from aurum.config import enabled_instruments, load_instruments
        return enabled_instruments(self.settings, load_instruments(self.settings.resolve(self.settings.instruments_config)))

    def _candles_due(self, now: datetime) -> bool:
        with session_scope(self.engine) as s:
            last = _utc(s.execute(select(func.max(DataCollectionLog.started_at))
                                  .where(DataCollectionLog.event == "run")).scalar())
        return last is None or now - last >= timedelta(seconds=self.settings.collection_interval_seconds - 5)

    def run(self, force_candles: bool = False) -> dict[str, Any]:
        if not enabled(self.settings):
            return {"outcome": "off", "reason": "MARKET_DATA_BACKEND is not metaapi, or METAAPI_* is not set."}
        from aurum.account.recorder import AccountRecorder
        from aurum.collectors.tick_collector import collect_tick
        from aurum.gateways.mt5_gateway import MT5Error
        now = self.clock()
        instruments = self._instruments()
        out: dict[str, Any] = {"outcome": "updated"}
        try:
            with self.gateway_factory(self.settings) as gw:
                run_id = f"feed-{uuid.uuid4().hex[:31]}"
                ticks = 0
                for inst in instruments:
                    try:
                        tick = collect_tick(gw, inst)
                    except MT5Error as exc:
                        out.setdefault("tickErrors", {})[inst.symbol] = str(exc)[:200]
                        continue
                    if tick:
                        iid = self.repo.instrument_id(inst.symbol) or self.repo.upsert_instrument(
                            inst.symbol, inst.broker_symbol, inst.asset_class, inst.description)
                        self.repo.upsert_tick(iid, tick, run_id)
                        ticks += 1
                out["ticks"] = ticks
                try:
                    out["account"] = AccountRecorder(self.engine).sync(
                        gw, lookback_days=self.settings.metaapi_account_lookback_days, now=now)
                except (MT5Error, ValueError) as exc:
                    out["account"] = {"error": f"{type(exc).__name__}: {exc}"[:300]}
                if force_candles or self._candles_due(now):
                    from aurum.services.market_data_service import MarketDataService
                    cc = gw.verify_clock(instruments, now_utc=now)
                    if not cc.ok:
                        out["candles"] = {"status": "skipped", "reason": cc.message}
                    else:
                        summary = MarketDataService(self.settings, gw, self.repo, snapshots=False).run(
                            instruments, self.settings.enabled_timeframes, now_utc=now)
                        out["candles"] = {"status": summary.status, "unavailable": summary.unavailable,
                                          "stored": sum(x.stored for x in summary.series)}
        except MT5Error as exc:
            log.warning("Broker feed failed: %s", exc)
            return {"outcome": "failed", "error": f"{type(exc).__name__}: {exc}"[:300]}
        if out.get("tickErrors") and not out["ticks"]:
            out["outcome"] = "failed"
        return out


def feed_from_settings(engine: Engine, settings: Settings) -> BrokerFeed:
    return BrokerFeed(engine, settings)
