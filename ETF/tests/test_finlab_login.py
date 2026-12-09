"""login_finlab()：CI 中憑證失效需立即失敗，不可進入瀏覽器登入等待。"""

from unittest.mock import MagicMock

import pytest

from ETF.services.finlab import client as client_mod


@pytest.fixture
def fake_login(monkeypatch: pytest.MonkeyPatch) -> MagicMock:
    login = MagicMock()
    monkeypatch.setattr(client_mod.finlab, "login", login)
    return login


def _set_id_token(monkeypatch: pytest.MonkeyPatch, value: object) -> None:
    from finlab import auth

    if isinstance(value, Exception):
        monkeypatch.setattr(auth, "get_id_token", MagicMock(side_effect=value))
    else:
        monkeypatch.setattr(auth, "get_id_token", MagicMock(return_value=value))


def test_ci_with_rejected_token_fails_without_browser_login(
    monkeypatch: pytest.MonkeyPatch, fake_login: MagicMock
) -> None:
    monkeypatch.setenv("CI", "true")
    _set_id_token(monkeypatch, None)

    assert client_mod.login_finlab() is False
    fake_login.assert_not_called()


def test_ci_token_check_error_fails_without_browser_login(
    monkeypatch: pytest.MonkeyPatch, fake_login: MagicMock
) -> None:
    monkeypatch.setenv("CI", "true")
    _set_id_token(monkeypatch, RuntimeError("HTTP 400"))

    assert client_mod.login_finlab() is False
    fake_login.assert_not_called()


def test_ci_with_valid_token_logs_in(
    monkeypatch: pytest.MonkeyPatch, fake_login: MagicMock
) -> None:
    monkeypatch.setenv("CI", "true")
    _set_id_token(monkeypatch, "id-token")

    assert client_mod.login_finlab() is True
    fake_login.assert_called_once()


def test_local_skips_precheck_and_allows_browser_login(
    monkeypatch: pytest.MonkeyPatch, fake_login: MagicMock
) -> None:
    monkeypatch.delenv("CI", raising=False)
    _set_id_token(monkeypatch, None)

    assert client_mod.login_finlab() is True
    fake_login.assert_called_once()


def test_login_error_returns_false(
    monkeypatch: pytest.MonkeyPatch, fake_login: MagicMock
) -> None:
    monkeypatch.delenv("CI", raising=False)
    fake_login.side_effect = RuntimeError("browser timeout")

    assert client_mod.login_finlab() is False
