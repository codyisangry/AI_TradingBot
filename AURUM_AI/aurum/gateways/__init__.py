"""AURUM AI gateways package: read-only, DEMO-only access to the broker account.

``open_gateway(settings)`` returns the gateway that MARKET_DATA_BACKEND selects:

* ``mt5`` (default): :class:`aurum.gateways.mt5_gateway.MT5Gateway`, the MetaTrader5 package next to a local terminal
  (Windows only).
* ``metaapi``: :class:`aurum.gateways.metaapi_gateway.MetaApiGateway`, the same MT5 account through MetaApi's cloud
  REST API (macOS, Linux, the hosted API).

Both have the same methods and return the same shapes, so callers never need to know which one they hold.
"""
from __future__ import annotations

from typing import Any


def open_gateway(settings: Any) -> Any:
    """The configured gateway, not yet connected (use it as a context manager)."""
    if getattr(settings, "market_data_backend", "mt5") == "metaapi":
        from aurum.gateways.metaapi_gateway import MetaApiGateway
        return MetaApiGateway(settings)
    from aurum.gateways.mt5_gateway import MT5Gateway
    return MT5Gateway(settings)
