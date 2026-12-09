"""
Finlab Client

負責 Finlab API 連線與快取管理。
"""

import os
import logging
import pandas as pd
import finlab
from finlab import data
from typing import Dict, Optional

logger = logging.getLogger(__name__)

_CI_REAUTH_HINT = (
    "請在本機執行 `python -m finlab login` 後再執行 `python -m finlab token --env`，"
    "更新 GitHub Secrets 的 FINLAB_REFRESH_TOKEN / FINLAB_SESSION_ID / FINLAB_API_KEY"
)


def _is_ci() -> bool:
    """是否在 CI（GitHub Actions 等會設定 CI=true）中執行。"""
    return os.getenv("CI", "").lower() in ("true", "1")


def login_finlab() -> bool:
    """登入 FinLab；CI 中憑證失效時立即失敗，不進入瀏覽器登入等待。

    ``finlab.login()`` 在 refresh token 被拒時會改走瀏覽器登入並等待約 5 分鐘，
    CI 沒有瀏覽器，只會白等後逾時。因此 CI 中先用 ``finlab.auth.get_id_token()``
    以環境變數憑證換取 id_token，換不到就直接回傳 False。

    Returns:
        登入成功為 True，否則 False（錯誤已寫入 log）。
    """
    if _is_ci():
        try:
            from finlab import auth as finlab_auth

            id_token = finlab_auth.get_id_token()
        except Exception as e:
            logger.error(f"Finlab 憑證檢查失敗（CI 不嘗試瀏覽器登入）：{e}。{_CI_REAUTH_HINT}")
            return False
        if not id_token:
            logger.error(f"Finlab 憑證失效或未設定（CI 不嘗試瀏覽器登入）。{_CI_REAUTH_HINT}")
            return False
    try:
        finlab.login()
        return True
    except Exception as e:
        logger.error(f"Finlab login failed: {e}")
        return False


class FinlabClient:
    """
    Finlab API 連線與快取管理。
    
    職責：
    - API 登入
    - 資料獲取（統一介面）
    - 快取管理
    """
    
    DATA_MAP = {
        "open": "price:開盤價", 
        "high": "price:最高價", 
        "low": "price:最低價", 
        "close": "price:收盤價", 
        "volume": "price:成交股數",
        "amount": "price:成交金額",
        "foreign_buy": "institutional_investors_trading_summary:外陸資買賣超股數(不含外資自營商)",
        "it_buy": "institutional_investors_trading_summary:投信買賣超股數",
        "dealer_buy": "institutional_investors_trading_summary:自營商買賣超股數(自行買賣)",
        "margin_balance": "margin_transactions:融資今日餘額",
        "short_balance": "margin_transactions:融券今日餘額",
        "margin_usage": "margin_transactions:融資使用率",
        "short_usage": "margin_transactions:融券使用率",
        "monthly_revenue": "monthly_revenue:當月營收",
        "monthly_revenue_yoy": "monthly_revenue:去年同月增減(%)",
        'revenue_mom': 'monthly_revenue:前期比較增減(%)',
        'top15_buy': 'etl:broker_transactions:top15_buy',
        "top15_sell": "etl:broker_transactions:top15_sell",
        "market_cap": "etl:market_value",
        "day_trade_vol": "intraday_trading:當日沖銷交易成交股數",
        'gross_margin': 'fundamental_features:營業毛利率',
        'operating_margin': 'fundamental_features:營業利益率',
        'roe': 'fundamental_features:ROE稅後',
        'eps': 'financial_statement:每股盈餘',
        'company_info': 'company_basic_info',
        'inventory': 'inventory'
    }
    
    # 單例模式快取
    _instance: Optional["FinlabClient"] = None
    _cache: Dict[str, pd.DataFrame] = {}
    _logged_in: bool = False
    
    def __new__(cls):
        if cls._instance is None:
            cls._instance = super().__new__(cls)
        return cls._instance
    
    def __init__(self):
        self.api_key = os.getenv("FINLAB_API_KEY")
    
    def login(self) -> bool:
        """登入 Finlab API"""
        if self._logged_in:
            return True
        self._logged_in = login_finlab()
        return self._logged_in
    
    def get_data(self, key: str) -> pd.DataFrame:
        """
        統一資料獲取介面。
        
        Args:
            key: DATA_MAP 中的 alias 或直接的 finlab 指令
            
        Returns:
            資料 DataFrame（可能為空）
        """
        finlab_cmd = self.DATA_MAP.get(key, key)
        
        if key in self._cache:
            return self._cache[key]
        
        try:
            df = data.get(finlab_cmd)
            self._cache[key] = df
            return df
        except Exception as e:
            # 認證失敗不可當成「空資料」吞掉，否則上游會靜默寫 0 筆並回報成功
            msg = str(e)
            if "Login failed" in msg or "SESSION_EXPIRED" in msg or "login" in msg.lower():
                logger.error(f"Finlab 認證失敗，無法獲取 '{key}' ({finlab_cmd}): {e}")
                raise
            logger.error(f"Failed to fetch data '{key}' ({finlab_cmd}): {e}")
            return pd.DataFrame()
    
    def clear_cache(self):
        """清除快取"""
        self._cache.clear()
