import os
from dotenv import load_dotenv
import sqlalchemy
from sqlalchemy import create_engine, event
from sqlalchemy.engine import make_url
import logging

logger = logging.getLogger(__name__)

MAINTENANCE_LOCK_TIMEOUT_MS = 5_000
MAINTENANCE_STATEMENT_TIMEOUT_MS = 600_000


def get_maintenance_engine() -> sqlalchemy.engine.Engine:
    """建立維護專用 engine（VACUUM FULL 用）。

    走 5432 Session 模式：整段連線綁定同一後端，連線時 ``SET`` 的 ``lock_timeout`` 才保證套用到
    每條語句（6543 Transaction Pooler 不保證）。``AUTOCOMMIT`` 讓 VACUUM 不在交易內執行。
    有 ``SUPABASE_DB_URL`` 時沿用其主機（CI 用），否則連 ``db.<ref>.supabase.co``。

    Returns:
        設好 lock_timeout 5 秒、statement_timeout 10 分鐘的 SQLAlchemy engine。

    Raises:
        ValueError: 缺少 Supabase 連線環境變數。
    """
    full_url = _load_full_db_url()
    if full_url:
        # CI 的 SUPABASE_DB_URL 可能是 Supavisor（IPv4）主機；沿用主機與帳號，只換成 5432 Session 埠
        url = make_url(full_url).set(port=5432)
    else:
        project_ref, db_password = _load_credentials()
        url = make_url(
            f"postgresql://postgres:{db_password}@db.{project_ref}.supabase.co:5432/postgres"
            "?sslmode=require"
        )
    engine = create_engine(url, isolation_level="AUTOCOMMIT", pool_pre_ping=True)

    @event.listens_for(engine, "connect")
    def _set_timeouts(dbapi_conn, _record) -> None:
        # 不用 startup options：Supavisor 不保證轉送；Session 模式下 SET 會留在同一後端
        with dbapi_conn.cursor() as cur:
            cur.execute(f"SET lock_timeout = {MAINTENANCE_LOCK_TIMEOUT_MS}")
            cur.execute(f"SET statement_timeout = {MAINTENANCE_STATEMENT_TIMEOUT_MS}")

    return engine


def _load_full_db_url() -> str | None:
    if os.path.exists('.env.local'):
        load_dotenv('.env.local')
    else:
        load_dotenv()
    return os.getenv("SUPABASE_DB_URL") or None


def _load_credentials() -> tuple[str, str]:
    """讀 .env.local／.env，回傳 (project_ref, db_password)。"""
    if os.path.exists('.env.local'):
        load_dotenv('.env.local')
    else:
        load_dotenv()
    supabase_url = os.getenv("NEXT_PUBLIC_SUPABASE_URL")
    db_password = os.getenv("SUPABASE_DB_PASSWORD")
    missing = [
        name for name, value in
        (("NEXT_PUBLIC_SUPABASE_URL", supabase_url), ("SUPABASE_DB_PASSWORD", db_password))
        if not value
    ]
    if missing:
        msg = f"Missing Supabase credentials: {', '.join(missing)}. Please check your .env.local or GitHub Secrets."
        logger.error(msg)
        raise ValueError(msg)
    return supabase_url.split("//")[1].split(".")[0], db_password


def get_db_engine():
    """
    Create and return SQLAlchemy engine for Supabase
    """
    project_ref, db_password = _load_credentials()

    try:
        DB_HOST = f"db.{project_ref}.supabase.co"
        DB_PORT = "6543"  # 使用 Transaction Pooler 埠號 (更適合 CI/CD 環境)
        DB_USER = "postgres"
        DB_NAME = "postgres"
        
        logger.info(f"Connecting to DB at {DB_HOST}:{DB_PORT} (sslmode=require)")
        
        # 使用連接池 host 並加入 sslmode=require
        DATABASE_URL = f"postgresql://{DB_USER}.{project_ref}:{db_password}@{DB_HOST}:{DB_PORT}/{DB_NAME}?sslmode=require"
        
        engine = create_engine(DATABASE_URL, pool_pre_ping=True)
        return engine
    except Exception as e:
        logger.error(f"Failed to create DB engine: {e}")
        raise
