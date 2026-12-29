"""
Opens many simultaneous fake conversations and reports how the server copes.
Start fake_server.py first, then for example:

    python stress.py --users 100 --seconds 30

"Late audio" is the gap between audio chunks, which should stay near 100 ms.
A rising p99 means listeners would start to hear stuttering.
"""

import argparse
import asyncio
import base64
import json
import statistics
import time

import websockets

FRAME = json.dumps({"type": "audio", "data": base64.b64encode(bytes(3200)).decode()})
START = json.dumps(
    {"type": "start", "language": "en", "dialect": "us_general", "scenario": "street_food"}
)


async def conversation(url, delay, seconds, gaps, results):
    await asyncio.sleep(delay)
    sender = None
    try:
        async with websockets.connect(url, open_timeout=20) as ws:
            await ws.send(START)
            if json.loads(await ws.recv())["type"] != "ready":
                raise RuntimeError("refused")

            async def talk():
                while True:
                    await ws.send(FRAME)
                    await asyncio.sleep(0.1)

            sender = asyncio.create_task(talk())
            previous, end = None, time.monotonic() + seconds
            while time.monotonic() < end:
                await asyncio.wait_for(ws.recv(), 15)
                now = time.perf_counter()
                if previous and now - previous < 4:  # skip the listening pauses
                    gaps.append((now - previous) * 1000)
                previous = now
        results.append(True)
    except Exception as exc:  # noqa: BLE001 - every failure is simply counted
        results.append(type(exc).__name__)
    finally:
        if sender:
            sender.cancel()


async def run(args):
    gaps, results = [], []
    ramp = max(5, args.users / 50)
    await asyncio.gather(
        *(
            conversation(args.url, i / args.users * ramp, args.seconds, gaps, results)
            for i in range(args.users)
        )
    )
    good = results.count(True)
    print(f"{args.users} users: {good} fine, {len(results) - good} failed")
    for name in {r for r in results if r is not True}:
        print(f"  {results.count(name)} x {name}")
    if len(gaps) > 100:
        gaps.sort()
        at = lambda p: gaps[int(len(gaps) * p)]  # noqa: E731
        print(f"Late audio: median {statistics.median(gaps):.0f} ms, "
              f"p95 {at(0.95):.0f} ms, p99 {at(0.99):.0f} ms")


parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--url", default="ws://127.0.0.1:8123/ws/session")
parser.add_argument("--users", type=int, default=50)
parser.add_argument("--seconds", type=int, default=20)
asyncio.run(run(parser.parse_args()))
