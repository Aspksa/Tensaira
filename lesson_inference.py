"""Conservative offline extraction from Russian user statements, not model responses."""
from dataclasses import dataclass
import re
import unicodedata


@dataclass(frozen=True)
class Inference:
    situation: str
    takeaway: str
    confident: bool


RULE = "Рабочее правило из разговора"
PREFERENCE = "Предпочтение из разговора"
DURABLE = re.compile(
    r"\b(?:всегда|никогда|обычно|как правило|отныне|впредь|больше не|"
    r"каждый (?:раз|день|понедельник|месяц)|постоянно|по умолчанию|на постоянной основе)\b", re.I
)
PRACTICAL = re.compile(
    r"^(?:в (?:отч[её]тах|документах|путевых листах|таблицах)|при (?:импорте|закрытии|проверке)|"
    r"перед (?:отправкой|закрытием|запуском)|теперь)\b.{0,140}"
    r"\b(?:пишем|ставим|сверяем|проверяем|храним|используем|записываем|указываем|"
    r"сохраняем|отмечаем|считаем|делаем|будем|буду|нужно|принято)\b", re.I
)
PREFER = re.compile(r"\b(?:я предпочитаю|мне удобнее|мне комфортнее|мне привычнее|я привык\w*)\b", re.I)
PRACTICE = re.compile(r"\b(?:у нас принято|у нас правило|мы договорились|наш порядок|наш стандарт)\b", re.I)
HEDGE = re.compile(r"\b(?:кажется|похоже|возможно|наверное|вероятно|подумываю|думаю|может быть|видимо)\b", re.I)
ONE_OFF = re.compile(
    r"\b(?:сегодня|вчера|завтра|послезавтра|пока что|на этой неделе|до обеда|"
    r"в этот раз|на этот раз|на разок|сейчас|однократно|разов\w*)\b", re.I
)
REQUEST = re.compile(
    r"^(?:пожалуйста\b|давай\b|давайте\b|могла бы\b|можешь\b|"
    r"сделай\w*\b|заполни\w*\b|найди\w*\b|напиши\w*\b|ответь\w*\b|"
    r"отправь\w*\b|скажи\w*\b|позвони\w*\b|посмотри\w*\b|проверь\w*\b|"
    r"обнови\w*\b|создай\w*\b|добавь\w*\b|пришли\w*\b|поставь\w*\b|"
    r"закрой\w*\b|удали\w*\b|запомни\w*\b|напомни\w*\b|не забудь\b)", re.I
)
QUESTION = re.compile(r"^(?:что|где|когда|почему|зачем|кто|сколько|какой|какая|какие|как)\s", re.I)
NONFACT = re.compile(
    r"\b(?:если бы|представь|допустим|гипотетически|в романе|в этом примере|"
    r"он сказал|она сказала|они говорят|цитата)\b", re.I
)
SENSITIVE = re.compile(
    r"\b(?:парол\w*|password|секретн\w* ключ\w*|api\s*[- ]?\s*(?:key|ключ\w*)|"
    r"токен\w* доступа|пин[- ]?код\w*|pin[- ]?код\w*|cvv|cvc|паспорт\w*|снилс)\b|"
    r"(?<!\d)(?:\d[ -]?){12,19}(?!\d)", re.I
)
PREFIX = re.compile(r"^(?:нет[,!]?\s+|не так[,.:]?\s+|поправлюсь[,.:]?\s+)", re.I)


def extract(text):
    """Keep verbatim assertions, no invented summary. Most chat does not become memory."""
    text = unicodedata.normalize("NFC", text.strip())
    if not text or len(text) > 4000 or NONFACT.search(text) or "```" in text:
        return None
    deferred = None
    for sentence in re.split(r"(?<=[.!?])\s+|\n+", text):
        candidate = " ".join(sentence.split())
        if not 16 <= len(candidate) <= 500 or "?" in candidate or any(c in candidate for c in '«»"'):
            continue
        if SENSITIVE.search(candidate) or ONE_OFF.search(candidate):
            continue
        candidate = PREFIX.sub("", candidate).strip()
        plain = re.sub(r"^(?:всегда|теперь|впредь|отныне)\s+", "", candidate, flags=re.I)
        if QUESTION.match(candidate) or REQUEST.match(candidate) or REQUEST.match(plain):
            continue
        pref = PREFER.search(candidate)
        durable = DURABLE.search(candidate) or PRACTICE.search(candidate) or PRACTICAL.search(candidate)
        if not (pref or durable):
            continue
        # A leading hedge is kept in the source, not part of the asserted draft text.
        hesitant = HEDGE.search(candidate)
        if hesitant:
            candidate = re.sub(r"^(?:(?:мне )?кажется|похоже|возможно|наверное|видимо)[,:]?\s+",
                               "", candidate, flags=re.I)
        candidate = candidate.rstrip(" .!;")
        if len(candidate.split()) < 4:
            continue
        if candidate:
            candidate = candidate[0].upper() + candidate[1:]
        hit = Inference(PREFERENCE if pref else RULE, candidate, not hesitant)
        if hit.confident:
            return hit
        if deferred is None:
            deferred = hit
    return deferred
