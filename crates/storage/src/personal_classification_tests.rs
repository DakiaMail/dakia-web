use super::*;
async fn change(store: &Store, a: &AuthorizedAccount, id: &str, change: Change) {
    let m = store.message(a, id).await.unwrap();
    let result = store
        .operation(
            a,
            Operation {
                id: uuid::Uuid::new_v4().to_string(),
                account_id: a.id().into(),
                target_id: id.into(),
                expected_revision: m.revision,
                change,
                status: OperationStatus::Pending,
                revision: 0,
            },
        )
        .await
        .unwrap();
    assert!(
        result.status == OperationStatus::Applied || matches!(result.change, Change::Read { .. })
    );
}
async fn detect(store: &Store, a: &AuthorizedAccount, id: &str, c: Classification) {
    store
        .queue_model(a, id, JobKind::Classify, "personal-first-1", None)
        .await
        .unwrap();
    let mut job = store.claim_model(a).await.unwrap().unwrap();
    job.status = JobStatus::Succeeded;
    store
        .finish_classification(a, job, Some(&c), None)
        .await
        .unwrap();
}
fn automated(types: Vec<DetectedType>) -> Classification {
    Classification {
        kind: InboxKind::Automated,
        status: CategoryStatus::Ready,
        types,
        policy_revision: "personal-first-1".into(),
        ..Default::default()
    }
}
#[tokio::test]
async fn read_mail_is_classified_and_overlapping_filters_run_before_paging() {
    let (_d, s, _u, a, _) = fixture().await;
    for i in 0..62 {
        let mut m = message(&a, &format!("m{i:03}"));
        m.unread = false;
        s.upsert_message(&a, m).await.unwrap();
        detect(
            &s,
            &a,
            &format!("m{i:03}"),
            automated(if i == 0 {
                vec![DetectedType::Receipt, DetectedType::Order]
            } else {
                vec![]
            }),
        )
        .await;
    }
    assert!(s.classification_candidate(&a).await.unwrap().is_none());
    let filter = ClassificationFilter {
        inbox_kind: Some(InboxKind::Automated),
        email_type: Some(DetectedType::Receipt),
        attention: false,
        transactions: false,
        conversations: false,
    };
    let rows = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].id, "m000");
    let filter = CachedSearchFilter {
        classification: filter,
        ..Default::default()
    };
    assert_eq!(s.cached_search_rows(&a, &filter).await.unwrap().len(), 1);
    s.index_search_headers(&a).await.unwrap();
    assert_eq!(s.full_text_rows(&a, &filter, None).await.unwrap().len(), 1);
}
#[tokio::test]
async fn corrections_sender_precedence_types_attention_and_restart() {
    let (d, s, _u, a, _) = fixture().await;
    for id in ["one", "two", "three"] {
        s.upsert_message(&a, message(&a, id)).await.unwrap();
        detect(&s, &a, id, automated(vec![DetectedType::Order])).await;
    }
    change(
        &s,
        &a,
        "two",
        Change::InboxKind {
            value: Some(InboxKind::Automated),
            sender: false,
        },
    )
    .await;
    change(
        &s,
        &a,
        "one",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: true,
        },
    )
    .await;
    assert_eq!(
        s.message(&a, "one").await.unwrap().inbox_kind(),
        InboxKind::Personal
    );
    assert_eq!(
        s.message(&a, "two").await.unwrap().inbox_kind(),
        InboxKind::Automated
    );
    assert_eq!(
        s.message(&a, "three").await.unwrap().inbox_kind(),
        InboxKind::Personal
    );
    change(
        &s,
        &a,
        "one",
        Change::DetectedType {
            value: DetectedType::Order,
            present: false,
        },
    )
    .await;
    change(
        &s,
        &a,
        "one",
        Change::DetectedType {
            value: DetectedType::FlightBooking,
            present: true,
        },
    )
    .await;
    change(&s, &a, "one", Change::Attention { value: Some(false) }).await;
    let mut c = automated(vec![DetectedType::Order]);
    c.attention.push(AttentionReason {
        label: "Flight changed".into(),
        expires_at: None,
    });
    detect(&s, &a, "one", c).await;
    let reopened = Store::open(d.path(), [4; 32]).await.unwrap();
    let auth = reopened.authorize(a.user_id(), a.id()).await.unwrap();
    let m = reopened.message(&auth, "one").await.unwrap();
    let c = m.classification.unwrap();
    assert_eq!(c.kind, InboxKind::Personal);
    assert_eq!(c.types, vec![DetectedType::FlightBooking]);
    assert!(c.details.is_empty());
    assert!(!c.needs_attention("2026-11-12"));
    change(
        &reopened,
        &auth,
        "one",
        Change::InboxKind {
            value: None,
            sender: true,
        },
    )
    .await;
    assert_eq!(
        reopened.message(&auth, "three").await.unwrap().inbox_kind(),
        InboxKind::Automated
    );
    change(
        &reopened,
        &auth,
        "two",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: false,
        },
    )
    .await;
    change(
        &reopened,
        &auth,
        "one",
        Change::InboxKind {
            value: Some(InboxKind::Automated),
            sender: true,
        },
    )
    .await;
    change(
        &reopened,
        &auth,
        "two",
        Change::InboxKind {
            value: None,
            sender: true,
        },
    )
    .await;
    assert_eq!(
        reopened
            .message(&auth, "two")
            .await
            .unwrap()
            .classification
            .unwrap()
            .source,
        ClassificationSource::Message
    );
    assert_eq!(
        reopened.message(&auth, "two").await.unwrap().inbox_kind(),
        InboxKind::Personal
    );
    // Sender preferences are scoped to one authorized account.
    let user = s.user("issuer", "owner").await.unwrap();
    let input=serde_json::from_value(serde_json::json!({"email":"other@example.invalid","display_name":"Other","provider":"imap","imap_host":"imap.invalid","imap_port":993,"imap_tls":"implicit","smtp_host":"smtp.invalid","smtp_port":465,"smtp_tls":"implicit","username":"other","password":"fixture-only"})).unwrap();
    let b = s.connect(&user, &input).await.unwrap();
    let b = s.authorize(&user, &b.id).await.unwrap();
    s.upsert_message(&b, message(&b, "one")).await.unwrap();
    assert_eq!(
        s.message(&b, "one").await.unwrap().inbox_kind(),
        InboxKind::Personal
    );
}
#[tokio::test]
async fn attention_expiry_and_manual_dismissal_are_independent_of_kind_and_read_state() {
    let (_d, s, _u, a, _) = fixture().await;
    let mut m = message(&a, "code");
    m.received_at = now();
    s.upsert_message(&a, m).await.unwrap();
    let mut c = automated(vec![DetectedType::VerificationCode]);
    c.attention.push(AttentionReason {
        label: "Code".into(),
        expires_at: Some("2000-01-01T00:00:00.000Z".into()),
    });
    detect(&s, &a, "code", c).await;
    let filter = ClassificationFilter {
        attention: true,
        ..Default::default()
    };
    assert!(s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap()
        .is_empty());
    change(&s, &a, "code", Change::Attention { value: Some(true) }).await;
    change(&s, &a, "code", Change::Read { value: true }).await;
    assert_eq!(
        s.inbox_rows_filtered(&a, None, None, &filter)
            .await
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        s.message(&a, "code").await.unwrap().inbox_kind(),
        InboxKind::Automated
    );
    change(&s, &a, "code", Change::Attention { value: Some(false) }).await;
    assert!(s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap()
        .is_empty());
}
#[tokio::test]
async fn stale_jobs_cannot_overwrite_corrections_and_failed_detection_stays_personal() {
    let (_d, s, _u, a, _) = fixture().await;
    s.upsert_message(&a, message(&a, "one")).await.unwrap();
    s.queue_model(&a, "one", JobKind::Classify, "personal-first-1", None)
        .await
        .unwrap();
    let mut job = s.claim_model(&a).await.unwrap().unwrap();
    change(
        &s,
        &a,
        "one",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: false,
        },
    )
    .await;
    job.status = JobStatus::Succeeded;
    s.finish_classification(&a, job.clone(), Some(&automated(vec![])), None)
        .await
        .unwrap();
    assert_eq!(
        s.model_job(&a, &job.id).await.unwrap().status,
        JobStatus::Failed
    );
    assert_eq!(
        s.message(&a, "one").await.unwrap().inbox_kind(),
        InboxKind::Personal
    );
}

#[tokio::test]
async fn migration_preserves_legacy_choices_and_restorable_snapshot() {
    use sqlx::sqlite::SqliteConnectOptions;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("legacy.sqlite");
    let db = sqlx::SqlitePool::connect_with(
        SqliteConnectOptions::new()
            .filename(&path)
            .create_if_missing(true),
    )
    .await
    .unwrap();
    let mut old = sqlx::migrate!("./migrations/account");
    old.migrations.to_mut().retain(|m| m.version <= 20);
    old.run(&db).await.unwrap();
    for (id, category) in [
        ("personal", "people"),
        ("unknown", "other"),
        ("automatic", "transactions"),
        ("newsletter", "newsletters"),
    ] {
        let document = serde_json::json!({"id":id,"category":category,"category_status":"ready","received_at":"2026-11-12T10:00:00.000Z","folder_ids":["INBOX"],"unread":false});
        sqlx::query("INSERT INTO messages(id,revision,document,category_override) VALUES(?,1,?,?)")
            .bind(id)
            .bind(document.to_string())
            .bind(if id == "automatic" {
                None
            } else {
                Some(category)
            })
            .execute(&db)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO push_jobs(message_id,subscription_id,document,state) VALUES('personal','fixture','{}','pending')").execute(&db).await.unwrap();
    let backup = dir.path().join("backup.sqlite");
    sqlx::query("VACUUM INTO ?")
        .bind(backup.to_str().unwrap())
        .execute(&db)
        .await
        .unwrap();
    sqlx::migrate!("./migrations/account")
        .run(&db)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, String>("SELECT state FROM push_jobs WHERE message_id='personal'")
            .fetch_one(&db)
            .await
            .unwrap(),
        "skipped"
    );
    let choices:Vec<(String,String,String)>=sqlx::query_as("SELECT id,json_extract(document,'$.classification.kind'),COALESCE(category_override,'') FROM messages ORDER BY id").fetch_all(&db).await.unwrap();
    assert_eq!(
        choices,
        vec![
            ("automatic".into(), "personal".into(), "".into()),
            (
                "newsletter".into(),
                "automated".into(),
                "newsletters".into()
            ),
            ("personal".into(), "personal".into(), "people".into()),
            ("unknown".into(), "personal".into(), "other".into())
        ]
    );
    assert_eq!(sqlx::query_scalar::<_,i64>("SELECT COUNT(*) FROM messages WHERE json_array_length(document,'$.classification.types')=0 AND json_extract(document,'$.classification.status')='pending'").fetch_one(&db).await.unwrap(),4);
    let restored = sqlx::SqlitePool::connect_with(SqliteConnectOptions::new().filename(backup))
        .await
        .unwrap();
    sqlx::migrate!("./migrations/account")
        .run(&restored)
        .await
        .unwrap();
    let restored_choices:Vec<(String,String,String)>=sqlx::query_as("SELECT id,json_extract(document,'$.classification.kind'),COALESCE(category_override,'') FROM messages ORDER BY id").fetch_all(&restored).await.unwrap();
    assert_eq!(restored_choices, choices);
}

#[tokio::test]
async fn deleting_mail_removes_detected_facts_and_corrections() {
    let (_d, s, _u, a, _) = fixture().await;
    s.upsert_message(&a, message(&a, "deleted")).await.unwrap();
    detect(&s, &a, "deleted", automated(vec![DetectedType::Order])).await;
    let db = s.db(&a).await.unwrap();
    sqlx::query("DELETE FROM messages WHERE id='deleted'")
        .execute(&db)
        .await
        .unwrap();
    assert_eq!(
        sqlx::query_scalar::<_, i64>(
            "SELECT COUNT(*) FROM message_classifications WHERE message_id='deleted'"
        )
        .fetch_one(&db)
        .await
        .unwrap(),
        0
    );
}

#[tokio::test]
async fn policy_changes_requeue_read_and_manual_mail_once_without_losing_corrections() {
    let (_d, s, _u, a, _) = fixture().await;
    let mut m = message(&a, "old");
    m.unread = false;
    s.upsert_message(&a, m).await.unwrap();
    detect(&s, &a, "old", automated(vec![DetectedType::Order])).await;
    change(
        &s,
        &a,
        "old",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: false,
        },
    )
    .await;
    change(
        &s,
        &a,
        "old",
        Change::DetectedType {
            value: DetectedType::FlightBooking,
            present: true,
        },
    )
    .await;
    s.requeue_classification_policy(&a, "next-policy")
        .await
        .unwrap();
    assert_eq!(
        s.classification_candidate(&a).await.unwrap().unwrap().id,
        "old"
    );
    let m = s.message(&a, "old").await.unwrap();
    assert_eq!(m.inbox_kind(), InboxKind::Personal);
    assert!(m
        .classification
        .unwrap()
        .types
        .contains(&DetectedType::FlightBooking));
    let revision = s.message(&a, "old").await.unwrap().revision;
    s.requeue_classification_policy(&a, "next-policy")
        .await
        .unwrap();
    assert_eq!(s.message(&a, "old").await.unwrap().revision, revision);
}

#[tokio::test]
async fn attention_age_limit_precedes_pagination_and_manual_marks() {
    let (_d, s, _u, a, _) = fixture().await;
    let now = Utc::now();
    for (id, age) in [("recent", 29), ("old", 31), ("future", -1)] {
        let mut m = message(&a, id);
        m.received_at = (now - Duration::days(age)).to_rfc3339();
        s.upsert_message(&a, m).await.unwrap();
        let mut c = automated(vec![DetectedType::EventInvitation]);
        c.attention.push(AttentionReason {
            label: "Event cancelled".into(),
            expires_at: None,
        });
        detect(&s, &a, id, c).await;
        change(&s, &a, id, Change::Attention { value: Some(true) }).await;
    }
    let filter = ClassificationFilter {
        attention: true,
        ..Default::default()
    };
    let rows = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(
        rows.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        vec!["recent"]
    );
    let search = CachedSearchFilter {
        classification: filter.clone(),
        ..Default::default()
    };
    assert_eq!(s.cached_search_rows(&a, &search).await.unwrap().len(), 1);
    s.index_search_headers(&a).await.unwrap();
    assert_eq!(s.full_text_rows(&a, &search, None).await.unwrap().len(), 1);
    let mut m = rows[0].clone();
    let now = "2026-11-13T12:00:00.000Z";
    for (received, expected) in [
        ("2026-10-14T12:00:00.000Z", true),
        ("2026-10-14T11:59:59.999Z", false),
        ("2026-11-13T12:00:00.001Z", false),
        ("2026-10-14T14:00:00+02:00", true),
        ("invalid", false),
    ] {
        m.received_at = received.into();
        assert_eq!(filter.matches(&m, now), expected, "{received}");
    }
}

#[tokio::test]
async fn attention_push_rechecks_age_at_delivery() {
    let (_d, s, user, a, _) = fixture().await;
    s.subscribe(&user, "one", "{\"id\":\"one\"}").await.unwrap();
    s.record_incremental(&a, "INBOX", &[], "bootstrap")
        .await
        .unwrap();
    let mut m = message(&a, "attention-arrival");
    m.received_at = (Utc::now() + Duration::hours(1)).to_rfc3339();
    let m = s.upsert_message(&a, m).await.unwrap();
    s.record_incremental(&a, "INBOX", &[m], "arrival")
        .await
        .unwrap();
    let mut c = automated(vec![DetectedType::SecurityAlert]);
    c.attention.push(AttentionReason {
        label: "Account security".into(),
        expires_at: None,
    });
    detect(&s, &a, "attention-arrival", c).await;
    change(
        &s,
        &a,
        "attention-arrival",
        Change::Attention { value: Some(true) },
    )
    .await;
    let mut current = s.message(&a, "attention-arrival").await.unwrap();
    current.received_at = (Utc::now() - Duration::seconds(1)).to_rfc3339();
    s.upsert_message(&a, current).await.unwrap();
    assert!(s.next_push(&a).await.unwrap().is_some());
    let mut m = s.message(&a, "attention-arrival").await.unwrap();
    m.received_at = (Utc::now() - Duration::days(31)).to_rfc3339();
    s.upsert_message(&a, m).await.unwrap();
    assert!(!s
        .push_send_allowed(&a, "attention-arrival", "one")
        .await
        .unwrap());
    assert!(s.next_push(&a).await.unwrap().is_none());
}

#[tokio::test]
async fn transactions_combine_receipts_and_invoices_before_paging_without_duplicates() {
    let (_d, s, _u, a, _) = fixture().await;
    for i in 0..64 {
        let id = format!("transaction-{i:03}");
        s.upsert_message(&a, message(&a, &id)).await.unwrap();
        let types = if i == 0 {
            vec![DetectedType::Receipt, DetectedType::Invoice]
        } else if i == 63 {
            vec![DetectedType::Order]
        } else if i % 2 == 0 {
            vec![DetectedType::Receipt]
        } else {
            vec![DetectedType::Invoice]
        };
        detect(&s, &a, &id, automated(types)).await;
    }
    let filter = ClassificationFilter {
        transactions: true,
        ..Default::default()
    };
    let first = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(first.len(), 51);
    let last = &first[49];
    let second = s
        .inbox_rows_filtered(&a, Some((&last.received_at, &last.id)), None, &filter)
        .await
        .unwrap();
    let ids = first
        .iter()
        .take(50)
        .chain(second.iter())
        .map(|m| m.id.clone())
        .collect::<std::collections::BTreeSet<_>>();
    assert_eq!(ids.len(), 63);
    assert!(!ids.contains("transaction-063"));
    assert_eq!(
        ids.iter()
            .filter(|id| id.as_str() == "transaction-000")
            .count(),
        1
    );
    for row in first.iter().chain(second.iter()) {
        assert!(filter.matches(row, &Utc::now().to_rfc3339()));
    }
    let search = CachedSearchFilter {
        classification: filter,
        ..Default::default()
    };
    assert_eq!(s.cached_search_rows(&a, &search).await.unwrap().len(), 50);
    s.index_search_headers(&a).await.unwrap();
    let indexed = s.full_text_rows(&a, &search, None).await.unwrap();
    assert_eq!(indexed.len(), 51);
    assert!(indexed.iter().all(|m| m.id != "transaction-063"));
}

#[tokio::test]
async fn snoozed_view_pages_local_threads_and_excludes_expired_and_obsolete_rows() {
    let (_d, s, _u, a, _) = fixture().await;
    let db = s.db(&a).await.unwrap();
    for i in 0..63 {
        let mut m = message(&a, &format!("s{i:03}"));
        m.folder_ids = vec!["Archive".into()];
        if i == 0 {
            m.provider_id =
                serde_json::json!({"folder":"Archive","uidvalidity":1,"uid":1}).to_string();
        }
        s.upsert_message(&a, m.clone()).await.unwrap();
        sqlx::query("INSERT INTO snoozes(thread_id,until,arrival_boundary) VALUES(?,?,?)")
            .bind(&m.thread_id)
            .bind(if i == 1 {
                "2000-01-01T00:00:00.000Z"
            } else {
                "2999-01-01T00:00:00.000Z"
            })
            .bind("")
            .execute(&db)
            .await
            .unwrap();
    }
    s.put_provider_document(&a, "thread:epoch:Archive", "2")
        .await
        .unwrap();
    s.upsert_message(&a, message(&a, "unsnoozed"))
        .await
        .unwrap();
    let filter = ClassificationFilter::default();
    let mut page = s
        .snoozed_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(page.len(), 51);
    page.truncate(50);
    let last = page.last().unwrap();
    let next = s
        .snoozed_rows_filtered(&a, Some((&last.received_at, &last.id)), None, &filter)
        .await
        .unwrap();
    assert_eq!(next.len(), 11);
    page.extend(next);
    let ids: std::collections::BTreeSet<_> = page.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids.len(), 61);
    assert!(!ids.contains("s000") && !ids.contains("s001") && !ids.contains("unsnoozed"));
    sqlx::query("DELETE FROM snoozes")
        .execute(&db)
        .await
        .unwrap();
    assert!(s
        .snoozed_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn sparse_views_use_indexes_instead_of_scanning_mailbox_json() {
    let (_d, s, _u, a, _) = fixture().await;
    let db = s.db(&a).await.unwrap();
    for (query, index) in [
        ("SELECT document FROM messages WHERE json_extract(document,'$.starred')=1 AND json_array_length(document,'$.folder_ids')>0 ORDER BY json_extract(document,'$.received_at') DESC,id DESC LIMIT 51", "messages_starred_received_order"),
        ("SELECT document FROM messages WHERE json_extract(document,'$.classification.attention_override')=1 OR json_array_length(document,'$.classification.attention')>0 ORDER BY json_extract(document,'$.received_at') DESC,id DESC LIMIT 51", "messages_attention_received_order"),
        ("SELECT m.document FROM snoozes s CROSS JOIN messages m WHERE s.until>'2026' AND CAST(json_extract(m.document,'$.thread_id') AS TEXT)=s.thread_id", "messages_thread_received_order"),
    ] {
        let plan = sqlx::query(&format!("EXPLAIN QUERY PLAN {query}")).fetch_all(&db).await.unwrap();
        let details: Vec<String> = plan.iter().map(|row| row.get("detail")).collect();
        assert!(details.iter().any(|detail| detail.contains(index)), "{details:?}");
        assert!(!details.iter().any(|detail| detail == "SCAN m"), "{details:?}");
    }
}

#[tokio::test]
async fn folder_rows_uses_ordered_index_and_tracks_membership_and_trash_changes() {
    let (_d, s, _u, a, _) = fixture().await;
    let db = s.db(&a).await.unwrap();
    for query in [
        "SELECT m.document FROM message_folders f CROSS JOIN messages m ON m.id=f.message_id WHERE f.folder='Sent' AND CASE WHEN json_valid(json_extract(m.document,'$.provider_id')) THEN NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.key='thread:epoch:'||json_extract(json_extract(m.document,'$.provider_id'),'$.folder') AND CAST(v.document AS INTEGER)<>json_extract(json_extract(m.document,'$.provider_id'),'$.uidvalidity')) ELSE 1 END AND NOT EXISTS(SELECT 1 FROM operations o WHERE json_extract(o.document,'$.target_id')=+m.id AND json_extract(o.document,'$.status')='pending' AND json_extract(o.document,'$.change.kind')='trash') ORDER BY f.received_at DESC, f.message_id DESC LIMIT 51",
        "SELECT m.document FROM message_folders f CROSS JOIN messages m ON m.id=f.message_id WHERE f.folder='Sent' AND (f.received_at, f.message_id)<('2026-11-27T00:00:00.000Z','m50') AND CASE WHEN json_valid(json_extract(m.document,'$.provider_id')) THEN NOT EXISTS(SELECT 1 FROM provider_documents v WHERE v.key='thread:epoch:'||json_extract(json_extract(m.document,'$.provider_id'),'$.folder') AND CAST(v.document AS INTEGER)<>json_extract(json_extract(m.document,'$.provider_id'),'$.uidvalidity')) ELSE 1 END AND NOT EXISTS(SELECT 1 FROM operations o WHERE json_extract(o.document,'$.target_id')=+m.id AND json_extract(o.document,'$.status')='pending' AND json_extract(o.document,'$.change.kind')='trash') ORDER BY f.received_at DESC, f.message_id DESC LIMIT 51",
    ] {
        let plan = sqlx::query(&format!("EXPLAIN QUERY PLAN {query}"))
            .fetch_all(&db)
            .await
            .unwrap();
        let details: Vec<String> = plan.iter().map(|row| row.get("detail")).collect();
        assert!(
            details
                .iter()
                .any(|detail| detail.contains("SEARCH f USING COVERING INDEX message_folders_order")),
            "{details:?}"
        );
        assert!(
            details
                .iter()
                .any(|detail| detail.contains("SEARCH o USING COVERING INDEX operations_pending_target_kind")),
            "{details:?}"
        );
        assert!(!details.iter().any(|detail| detail.contains("TEMP B-TREE")), "{details:?}");
        assert!(!details.iter().any(|detail| detail.starts_with("SCAN m")), "{details:?}");
    }

    // Seed non-Sent noise so sparse folder scans must not walk unrelated mail.
    for i in 0..120 {
        let mut m = message(&a, &format!("inbox-{i:03}"));
        m.received_at = format!("2026-11-27T12:{:02}:{:02}.000Z", i / 60, i % 60);
        s.upsert_message(&a, m).await.unwrap();
    }
    // Insert Sent messages out of chronological order, including tied timestamps
    // and membership across two Sent candidate folders.
    let order = [12, 3, 55, 0, 29, 41, 18, 59, 7, 44];
    for idx in 0..60 {
        let rank = if idx < order.len() { order[idx] } else { idx };
        let mut m = message(&a, &format!("sent-{idx:03}"));
        m.folder_ids = if idx % 15 == 0 {
            vec!["Sent".into(), "Sent Messages".into()]
        } else if idx % 10 == 0 {
            vec!["Sent Messages".into()]
        } else {
            vec!["Sent".into()]
        };
        // Give idx 1 and idx 2 identical timestamps to verify deterministic tie-breaking.
        let minute = if idx == 1 || idx == 2 { 59 } else { rank % 60 };
        let day = 1 + (rank % 27);
        m.received_at = format!("2026-10-{day:02}T10:{minute:02}:00.000Z");
        s.upsert_message(&a, m).await.unwrap();
    }
    // Stale IMAP UIDVALIDITY message in Sent must be filtered out.
    s.put_provider_document(&a, "thread:epoch:Sent", "2")
        .await
        .unwrap();
    let mut stale = message(&a, "sent-stale");
    stale.folder_ids = vec!["Sent".into()];
    stale.provider_id = r#"{"account_id":"a","folder":"Sent","uidvalidity":1,"uid":9}"#.into();
    stale.received_at = "2026-11-28T00:00:00.000Z".into();
    s.upsert_message(&a, stale).await.unwrap();
    // Pending trash operation hides the message from Sent immediately.
    let mut trashed = message(&a, "sent-trashed");
    trashed.folder_ids = vec!["Sent".into()];
    trashed.received_at = "2026-11-28T01:00:00.000Z".into();
    let trashed = s.upsert_message(&a, trashed).await.unwrap();
    s.operation(
        &a,
        Operation {
            id: "op-trash-sent".into(),
            account_id: a.id().into(),
            target_id: trashed.id.clone(),
            expected_revision: trashed.revision,
            change: Change::Trash,
            status: OperationStatus::Pending,
            revision: 0,
        },
    )
    .await
    .unwrap();

    let folders = vec!["Sent".to_owned(), "Sent Messages".to_owned()];
    let mut collected = Vec::new();
    let mut before: Option<(String, String)> = None;
    loop {
        let mut page = s
            .folder_rows(
                &a,
                &folders,
                before.as_ref().map(|(d, i)| (d.as_str(), i.as_str())),
            )
            .await
            .unwrap();
        let has_more = page.len() > 50;
        page.truncate(50);
        before = page.last().map(|m| (m.received_at.clone(), m.id.clone()));
        collected.extend(page);
        if !has_more {
            break;
        }
    }
    assert_eq!(collected.len(), 60);
    assert!(!collected.iter().any(|m| m.id == "sent-stale" || m.id == "sent-trashed"));
    for pair in collected.windows(2) {
        assert!(
            (pair[0].received_at.as_str(), pair[0].id.as_str())
                > (pair[1].received_at.as_str(), pair[1].id.as_str()),
            "out of order: {:?} before {:?}",
            (&pair[0].received_at, &pair[0].id),
            (&pair[1].received_at, &pair[1].id)
        );
    }

    // Triggers keep message_folders synchronized on folder updates, date updates, and deletes.
    let mut moved = collected[0].clone();
    moved.folder_ids = vec!["Archive".into()];
    s.upsert_message(&a, moved.clone()).await.unwrap();
    let after_move = s.folder_rows(&a, &folders, None).await.unwrap();
    assert!(!after_move.iter().any(|m| m.id == moved.id));
    let mut retimed = collected[1].clone();
    retimed.received_at = "2026-12-01T00:00:00.000Z".into();
    s.upsert_message(&a, retimed.clone()).await.unwrap();
    assert_eq!(s.folder_rows(&a, &folders, None).await.unwrap()[0].id, retimed.id);
    sqlx::query("DELETE FROM messages WHERE id=?")
        .bind(&retimed.id)
        .execute(&db)
        .await
        .unwrap();
    let remaining: i64 = sqlx::query_scalar("SELECT COUNT(*) FROM message_folders WHERE message_id=?")
        .bind(&retimed.id)
        .fetch_one(&db)
        .await
        .unwrap();
    assert_eq!(remaining, 0);
}

#[tokio::test]
async fn type_filter_tracks_overlapping_corrections_and_pages_before_limiting() {
    let (_d, s, _u, a, _) = fixture().await;
    for i in 0..60 {
        let id = format!("typed{i:03}");
        s.upsert_message(&a, message(&a, &id)).await.unwrap();
        detect(
            &s,
            &a,
            &id,
            automated(vec![
                DetectedType::Receipt,
                DetectedType::Invoice,
                DetectedType::Order,
            ]),
        )
        .await;
    }
    let filter = ClassificationFilter {
        inbox_kind: Some(InboxKind::Automated),
        email_type: Some(DetectedType::Receipt),
        attention: false,
        transactions: false,
        conversations: false,
    };
    let mut first = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(first.len(), 51);
    first.truncate(50);
    let last = first.last().unwrap();
    let next = s
        .inbox_rows_filtered(&a, Some((&last.received_at, &last.id)), None, &filter)
        .await
        .unwrap();
    assert_eq!(next.len(), 10);
    assert!(next.iter().all(|m| !first.iter().any(|old| old.id == m.id)));
    let transactions = ClassificationFilter {
        inbox_kind: Some(InboxKind::Automated),
        transactions: true,
        ..Default::default()
    };
    let mut transaction_page = s
        .inbox_rows_filtered(&a, None, None, &transactions)
        .await
        .unwrap();
    assert_eq!(transaction_page.len(), 51);
    transaction_page.truncate(50);
    let last_transaction = transaction_page.last().unwrap();
    let tail = s
        .inbox_rows_filtered(
            &a,
            Some((&last_transaction.received_at, &last_transaction.id)),
            None,
            &transactions,
        )
        .await
        .unwrap();
    assert_eq!(tail.len(), 10);
    assert!(tail
        .iter()
        .all(|m| !transaction_page.iter().any(|old| old.id == m.id)));
    change(
        &s,
        &a,
        "typed000",
        Change::DetectedType {
            value: DetectedType::Receipt,
            present: false,
        },
    )
    .await;
    let db = s.db(&a).await.unwrap();
    let types: Vec<String> =
        sqlx::query_scalar("SELECT email_type FROM message_types WHERE message_id='typed000'")
            .fetch_all(&db)
            .await
            .unwrap();
    assert_eq!(types, vec!["invoice", "order"]);
    change(
        &s,
        &a,
        "typed000",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: false,
        },
    )
    .await;
    let filter = ClassificationFilter {
        inbox_kind: Some(InboxKind::Personal),
        email_type: Some(DetectedType::Order),
        attention: false,
        transactions: false,
        conversations: false,
    };
    assert_eq!(
        s.inbox_rows_filtered(&a, None, None, &filter)
            .await
            .unwrap()
            .len(),
        1
    );
    sqlx::query("DELETE FROM messages WHERE id='typed000'")
        .execute(&db)
        .await
        .unwrap();
    let count: i64 =
        sqlx::query_scalar("SELECT COUNT(*) FROM message_types WHERE message_id='typed000'")
            .fetch_one(&db)
            .await
            .unwrap();
    assert_eq!(count, 0);
}

#[tokio::test]
async fn mailbox_counts_are_totals_and_match_folder_filters() {
    let (_dir, store, user, a, input) = fixture().await;
    let other = store.connect(&user, &input).await.unwrap();
    let b = store.authorize(&user, &other.id).await.unwrap();
    for i in 0..70 {
        let mut m = message(&a, &format!("count-{i}"));
        m.received_at = now();
        m.unread = i % 2 == 0;
        m.starred = true;
        m.classification = Some(Classification {
            attention_override: Some(true),
            ..Default::default()
        });
        store.upsert_message(&a, m).await.unwrap();
        change(
            &store,
            &a,
            &format!("count-{i}"),
            Change::Attention { value: Some(true) },
        )
        .await;
    }
    let filter = ClassificationFilter {
        attention: true,
        ..Default::default()
    };
    assert_eq!(
        store
            .inbox_rows_filtered(&a, None, None, &filter)
            .await
            .unwrap()
            .len(),
        51
    );
    assert_eq!(
        store.mailbox_counts(&a).await.unwrap(),
        serde_json::json!({"starred":70,"attention":70})
    );
    assert_eq!(
        store.mailbox_counts(&b).await.unwrap(),
        serde_json::json!({"starred":0,"attention":0})
    );
    for (id, folders, old, dismissed) in [
        ("count-0", vec!["Archive"], false, false),
        ("count-1", vec![], false, false),
        ("count-2", vec!["INBOX"], true, false),
        ("count-3", vec!["INBOX"], false, true),
    ] {
        let mut m = store.message(&a, id).await.unwrap();
        m.folder_ids = folders.into_iter().map(String::from).collect();
        if old {
            m.received_at = "2000-01-01T00:00:00Z".into();
        }
        store.upsert_message(&a, m).await.unwrap();
        if dismissed {
            change(&store, &a, id, Change::Attention { value: Some(false) }).await;
        }
    }
    assert_eq!(
        store.mailbox_counts(&a).await.unwrap(),
        serde_json::json!({"starred":69,"attention":66})
    );
}

#[tokio::test]
async fn conversation_order_uses_sent_evidence_and_excludes_later_notices() {
    let (_d, s, _u, a, _) = fixture().await;
    let filter = ClassificationFilter {
        conversations: true,
        ..Default::default()
    };
    for (id, day) in [
        ("incoming", 10),
        ("unrelated", 11),
        ("mine", 12),
        ("notice", 13),
        ("uncertain", 14),
    ] {
        let mut m = message(&a, id);
        m.received_at = format!("2026-10-{day}T00:00:00.000Z");
        if id == "mine" {
            m.folder_ids = vec!["Sent".into()];
            m.sender.email = "me@example.invalid".into();
        }
        s.upsert_message(&a, m.clone()).await.unwrap();
        if id != "unrelated" && id != "uncertain" {
            s.put_provider_document(
                &a,
                &format!("thread-headers:{id}"),
                r#"{"ids":["topic@example.invalid"],"gmail":null,"fingerprint":"test"}"#,
            )
            .await
            .unwrap();
        }
        if id != "mine" {
            let mut c = automated(vec![]);
            if id != "notice" {
                c.kind = InboxKind::Personal;
            }
            if id == "unrelated" {
                c.conversation_at = Some(m.received_at.clone());
            }
            detect(&s, &a, id, c).await;
        }
    }
    let rows = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(rows.len(), 1);
    let incoming = s.message(&a, "incoming").await.unwrap();
    let sent = s.message(&a, "mine").await.unwrap();
    s.learn_recipients(
        &a,
        "sent:mine",
        &[incoming.sender.clone()],
        &sent.received_at,
    )
    .await
    .unwrap();
    let rows = s
        .inbox_rows_filtered(&a, None, None, &filter)
        .await
        .unwrap();
    assert_eq!(
        rows.iter().map(|m| m.id.as_str()).collect::<Vec<_>>(),
        ["incoming", "unrelated"]
    );
    assert_eq!(rows[0].conversation_at(), Some(sent.received_at.as_str()));
    assert_eq!(rows[0].received_at, incoming.received_at);
    let next = s
        .inbox_rows_filtered(&a, Some((&sent.received_at, "incoming")), None, &filter)
        .await
        .unwrap();
    assert_eq!(next.len(), 1);
    assert_eq!(next[0].id, "unrelated");
    change(
        &s,
        &a,
        "incoming",
        Change::InboxKind {
            value: Some(InboxKind::Automated),
            sender: false,
        },
    )
    .await;
    assert_eq!(
        s.inbox_rows_filtered(&a, None, None, &filter)
            .await
            .unwrap()
            .len(),
        1
    );
    change(
        &s,
        &a,
        "uncertain",
        Change::InboxKind {
            value: Some(InboxKind::Personal),
            sender: false,
        },
    )
    .await;
    s.requeue_classification_policy(&a, "future-policy")
        .await
        .unwrap();
    assert_eq!(
        s.inbox_rows_filtered(&a, None, None, &filter)
            .await
            .unwrap()[0]
            .id,
        "uncertain"
    );
}
