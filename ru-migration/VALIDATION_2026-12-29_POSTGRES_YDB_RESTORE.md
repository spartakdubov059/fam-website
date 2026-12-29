# Репетиция PostgreSQL → YDB → восстановление

Проверенная ревизия [423029c](https://github.com/spartakdubov059/fam-website/commit/423029c25cbdc6f699994f5c925bc78ea1dd934e),
дерево `0b8ce1fb0911118bf70f141cc025f515a2b62f52`. Дата 29 декабря 2026.
Node 22.16.0, Podman на Apple Silicon с Rosetta, отдельные временные
контейнеры PostgreSQL и YDB. Образы закреплены по digest в скриптах.
Источник и целевая база использовали только синтетические записи.

Запущена команда:

```sh
export CONTAINERS_CONF="$PWD/ru-migration/compat/local-staging/podman-rosetta.conf"
export FAM_RU_PODMAN_CONNECTION=volna-ru-firstboot-1229
CONTAINER_ENGINE=podman FAM_RU_PODMAN_ROSETTA=1 FAM_RU_SYNTHETIC_SEQUENTIAL=1 \
  bash ru-migration/compat/run-synthetic-isolated-linked.sh
```

Имя подключения относится к машине, созданной для этого прогона.
Перед повторением укажите имя своей отдельно подготовленной машины.
На этом Mac для первого запуска новой машины потребовалась локальная
коррекция параметра overwrite в сгенерированном ignition-файле.
После прогона машина остановлена.

Код завершения 0. Ключевые строки результата:

```text
POSTGRES_YDB_COMPLETE_MINIMAL_PASS: coordinated export, linked accounts and independent restore
POSTGRES_COMPLETE_MINIMAL_EXPORT_PASS: all catalogued sources, linked synthetic records, explicit empty dispositions, shared snapshot
```

SHA-256 полного локального журнала
`ab458f0a41ceac3906e875c88ba20e42b8a7c67c7647a7b4ebae579dc50ad6b7`.
В журнале YDB встречаются сообщения о пустом диапазоне при DDL с итоговым
`Status: SUCCESS`. Успех подтверждён завершением проверок приложения.

## Границы

Проверены согласованный экспорт каталога, связанные синтетические аккаунты,
импорт, резервная копия и восстановление в отдельную YDB, включая отказ при
конфликтующих данных. Репетиция использует минимальное синтетическое
наполнение и явные решения по пустым источникам. Она не доказывает перенос
всех исторических записей, реальный вход Яндекс ID или доступность сайта в РФ.
В последовательном режиме дополнительные тесты после репетиции в скрипте
не запускаются. Реальные данные и production не использовались.

После прогона добавлен ранний выход при остановке YDB. Обе ветки отказа
проверены имитацией остановленного контейнера; успешный путь выше проверен
на предыдущей ревизии.
