# -*- coding: utf-8 -*-
"""一次性脚本：给历史诊断回填 model_used

背景：AIDiagnosisResult.diagnosis_json 里早期没写 model_used，
导致质量看板「按模型」统计大量落到 unknown。
数据源：AIDiagnosisResult.model_config_id → AI_MODEL_CONFIGS.model_name。

用法：
  cd api && ./.venv/bin/python ../scripts/backfill_diagnosis_model.py         # 只统计
  cd api && ./.venv/bin/python ../scripts/backfill_diagnosis_model.py --apply # 写库
"""
import asyncio
import json
import sys
from pathlib import Path

# 脚本在 scripts/ 下执行，把 api/ 加进 sys.path 才能 import app.*
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "api"))

from sqlalchemy import select  # noqa: E402

from app.core.database import async_session  # noqa: E402
from app.models import AIDiagnosisResult, AIModelConfig  # noqa: E402


async def main(apply: bool) -> None:
    async with async_session() as session:
        names = {c.id: c.model_name for c in (await session.execute(select(AIModelConfig))).scalars()}
        rows = list((await session.execute(
            select(AIDiagnosisResult).where(AIDiagnosisResult.model_config_id.isnot(None))
        )).scalars())
        updated = skipped = 0
        samples = []
        for r in rows:
            try:
                payload = json.loads(r.diagnosis_json or "{}")
            except (ValueError, TypeError):
                skipped += 1
                continue
            if payload.get("model_used"):
                continue
            name = names.get(r.model_config_id)
            if not name:
                skipped += 1
                continue
            payload["model_used"] = name
            r.diagnosis_json = json.dumps(payload, ensure_ascii=False)
            updated += 1
            if len(samples) < 3:
                samples.append((r.id, r.model_config_id, name))
        if apply:
            await session.commit()
    print(f"candidates={len(rows)} updated={updated} skipped={skipped} apply={apply}")
    for s in samples:
        print("  sample:", s)


if __name__ == "__main__":
    asyncio.run(main("--apply" in sys.argv))
