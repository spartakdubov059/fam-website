# Подготовка ревизии Yandex Serverless Containers

Это дополнительный вариант для уже собранного контейнера из cloud-ru.
Основной вариант Cloud Functions не меняется. Скрипт работает с локальными
JSON и не подключается к облаку, не создаёт ресурсов и не проверяет счета.

Входной JSON содержит containerId, serviceAccountId, imageUrl без тега,
imageDigest в формате sha256 с 64 шестнадцатеричными символами, origin с HTTPS,
databaseUrl, yandexClientId, bucket, sender и secrets. В secrets нужны ровно
четыре ссылки FAM_RU_SESSION_SECRET, FAM_RU_SAFETY_HMAC_KEY,
FAM_RU_S3_ACCESS_KEY_ID и FAM_RU_S3_SECRET_ACCESS_KEY. Каждая ссылка содержит
id, versionId и key существующей версии Lockbox. Значения секретов в файл
не записывать. Образ должен быть в реестре cr.yandex.

Локально сформировать тело REST-запроса

    node ru-migration/deploy/yandex-container-revision.mjs prepare config.json

Сравнить отдельно полученный уполномоченным оператором ответ GetRevision

    node ru-migration/deploy/yandex-container-revision.mjs verify config.json REVISION_ID response.json

При несовпадении команда возвращает код 2. Совпадение подтверждает только
сравненные поля конфигурации. Ответ API и конфигурацию следует хранить в
защищённом месте. Проверка не подтверждает права IAM, отсутствие публичного
доступа, содержимое секретов, фактическое исполнение или нулевой счёт.
Облачные операции и публикация запрещены до отдельного согласования условий
и бюджета. Проверка на реальном Yandex Cloud пока не выполнена.

Описание полей приведено в официальной документации Container.DeployRevision
и Container.GetRevision Yandex Cloud.

Для режима без постоянных S3-ключей добавьте в конфигурацию
`"storageMode": "yandex-metadata"`. В secrets оставьте только
FAM_RU_SESSION_SECRET и FAM_RU_SAFETY_HMAC_KEY. Прикреплённому сервисному
аккаунту потребуются ограниченные права на выделенный закрытый бакет.
Выдача архивных фото проходит через авторизованный API приложения.
Реальные права IAM, ограничения размера ответа и работу Object Storage
нужно отдельно подтвердить на согласованном стенде. Режим выключен по умолчанию.
