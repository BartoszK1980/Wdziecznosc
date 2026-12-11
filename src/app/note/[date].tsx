import { Feather } from '@expo/vector-icons';
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AppState, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { DayEditor, type DayEditorHandle } from '@/components/day-editor';
import { Card, Chip, Muted, SectionLabel } from '@/components/ui';
import { Fonts, MaxContentWidth, Radius, Spacing } from '@/constants/theme';
import { dateKey, EDIT_WINDOW_DAYS, isEditable, TAGS, type Tag } from '@/db/db';
import { loadDayMeta, MAX_NOTE_LENGTH, setNote, setTags, toggleFavorite } from '@/db/days';
import { loadDay } from '@/db/entries';
import { useTheme } from '@/hooks/use-theme';
import { formatLongDate } from '@/i18n/dates';
import { scheduleSync } from '@/sync/sync';

const SAVE_DEBOUNCE_MS = 600;

/**
 * Edytor dnia. W koncepcie to okno "Nowa notatka" z przyciskiem "Zapisz notatke";
 * tutaj przycisku nie ma — tresc zapisuje sie sama po chwili przerwy w pisaniu.
 * Dzieki temu nie da sie stracic wpisu przez zamkniecie okna ani przez ubicie
 * aplikacji w trakcie.
 */
export default function NoteScreen() {
  const { t, i18n } = useTranslation();
  const colors = useTheme();
  const navigation = useNavigation();
  const params = useLocalSearchParams<{ date?: string }>();
  const date = typeof params.date === 'string' ? params.date : dateKey();

  /**
   * Okno edycji to 7 dni. Starsze dni zostaja widoczne, ale bez pol do pisania —
   * inaczej kalendarz pozwalalby otworzyc dowolny dzien i dopisac cos wstecz,
   * co przeczy sensowi codziennej praktyki.
   */
  const editable = isEditable(date);

  const [note, setNoteState] = useState('');
  const [tags, setTagsState] = useState<Tag[]>([]);
  const [favorite, setFavorite] = useState(false);
  /**
   * Czy w chwili otwarcia dzien mial juz zapisane wdziecznosci. Ustalane raz,
   * przy wejsciu — tytul nie przeskakuje z „Nowa notatka” na „Notatka” w trakcie
   * pisania pierwszego wpisu.
   */
  const [hadEntries, setHadEntries] = useState(false);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    let active = true;
    void Promise.all([loadDayMeta(date), loadDay(date)]).then(([meta, day]) => {
      if (!active) return;
      setNoteState(meta.note);
      setTagsState(meta.tags);
      setFavorite(meta.favorite);
      setHadEntries(day.slots.length > 0 || meta.note.trim().length > 0);
    });
    return () => {
      active = false;
    };
  }, [date]);

  /** Tresc notatki wpisana, ale jeszcze nie zapisana (czeka na debounce). */
  const pendingNote = useRef<{ date: string; text: string } | null>(null);

  // Zapis od razu, bez czekania na debounce. Wyjscie z ekranu, odmontowanie
  // i zejscie w tlo nie moga wyrzucic tekstu wpisanego przed chwila.
  const flushNote = useCallback(async () => {
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = null;
    const unsaved = pendingNote.current;
    if (!unsaved) return;
    pendingNote.current = null;
    await setNote(unsaved.date, unsaved.text);
    scheduleSync();
  }, []);

  const editorRef = useRef<DayEditorHandle>(null);

  // Zamkniecie ekranu (strzalka wstecz, przycisk "wstecz" telefonu) czeka, az
  // oczekujacy tekst trafi do bazy. Bez tego ekran glowny odswieza sie
  // rownolegle z zapisem i pokazuje dzien jeszcze bez nowego wpisu.
  useEffect(
    () =>
      navigation.addListener('beforeRemove', (event) => {
        if (!pendingNote.current && !editorRef.current?.hasPending()) return;
        event.preventDefault();
        void Promise.allSettled([flushNote(), editorRef.current?.flush()]).then(() =>
          navigation.dispatch(event.data.action)
        );
      }),
    [navigation, flushNote]
  );

  // Siatka bezpieczenstwa tam, gdzie zamkniecia nie da sie wstrzymac (np. gest
  // na iOS): blur, odmontowanie i zejscie aplikacji w tlo zapisuja od razu.
  useFocusEffect(
    useCallback(
      () => () => {
        void flushNote();
      },
      [flushNote]
    )
  );
  useEffect(
    () => () => {
      void flushNote();
    },
    [flushNote]
  );
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (state) => {
      if (state !== 'active') void flushNote();
    });
    return () => subscription.remove();
  }, [flushNote]);

  const onChangeNote = (text: string) => {
    setNoteState(text);
    pendingNote.current = { date, text };
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => void flushNote(), SAVE_DEBOUNCE_MS);
  };

  const onToggleTag = (tag: Tag) => {
    const next = tags.includes(tag) ? tags.filter((x) => x !== tag) : [...tags, tag];
    setTagsState(next);
    void setTags(date, next).then(() => scheduleSync());
  };

  const onToggleFavorite = useCallback(() => {
    void toggleFavorite(date).then((next) => {
      setFavorite(next);
      scheduleSync();
    });
  }, [date]);

  useLayoutEffect(() => {
    navigation.setOptions({
      // "Nowa notatka" tylko dla dzisiejszego dnia, ktory nie ma jeszcze tresci —
      // otwierajac 10 sierpnia z kalendarza albo wracajac do zapisanego dzis
      // wpisu, uzytkownik nie tworzy niczego nowego.
      title: date === dateKey() && !hadEntries ? t('editor.titleNew') : t('editor.titleEdit'),
      headerRight: () =>
        editable ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('notes.favorites')}
          onPress={onToggleFavorite}
          hitSlop={Spacing.sm}>
          <Feather
            name="heart"
            size={22}
            color={favorite ? colors.accent : colors.textMuted}
            // wypelnione serce = ulubione; sam obrys nie odroznia sie dosc mocno
            style={favorite ? undefined : styles.outlineHeart}
          />
        </Pressable>
        ) : null,
    });
  }, [navigation, favorite, colors, onToggleFavorite, t, editable, date, hadEntries]);

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: colors.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <View style={styles.column}>
          <View style={styles.field}>
            <SectionLabel>{t('editor.date')}</SectionLabel>
            <Card style={styles.dateCard}>
              <Text style={[styles.dateText, { color: colors.text }]}>
                {formatLongDate(date, i18n.language)}
              </Text>
              <Feather name="calendar" size={18} color={colors.textMuted} />
            </Card>
          </View>

          {!editable ? (
            <View style={[styles.locked, { backgroundColor: colors.surfaceWarm }]}>
              <Feather name="lock" size={16} color={colors.textMuted} />
              <Muted size={14}>{t('editor.readOnly', { count: EDIT_WINDOW_DAYS })}</Muted>
            </View>
          ) : null}

          <View style={styles.field}>
            <SectionLabel>{t('editor.question')}</SectionLabel>
            <DayEditor ref={editorRef} date={date} editable={editable} />
          </View>

          {editable || tags.length > 0 ? (
            <View style={styles.field}>
              <View style={styles.labelRow}>
                <SectionLabel>{t('editor.tags')}</SectionLabel>
                {editable ? <Muted size={13}>{t('editor.optional')}</Muted> : null}
              </View>
              <View style={styles.chips}>
                {(editable ? TAGS : TAGS.filter((tag) => tags.includes(tag))).map((tag) => (
                  <Chip
                    key={tag}
                    label={t(`tags.${tag}`)}
                    selected={tags.includes(tag)}
                    onPress={() => editable && onToggleTag(tag)}
                  />
                ))}
              </View>
            </View>
          ) : null}

          {editable || note ? (
            <View style={styles.field}>
              <View style={styles.labelRow}>
                <SectionLabel>{t('editor.extra')}</SectionLabel>
                {editable ? <Muted size={13}>{t('editor.optional')}</Muted> : null}
              </View>
              {editable ? (
                <TextInput
                  value={note}
                  onChangeText={onChangeNote}
                  placeholder={t('editor.extraPlaceholder')}
                  placeholderTextColor={colors.textMuted}
                  multiline
                  maxLength={MAX_NOTE_LENGTH}
                  textAlignVertical="top"
                  style={[
                    styles.noteInput,
                    { color: colors.text, backgroundColor: colors.surface, borderColor: colors.border },
                  ]}
                />
              ) : (
                <Text style={[styles.noteInput, { color: colors.text, backgroundColor: colors.surface, borderColor: colors.border }]}>
                  {note}
                </Text>
              )}
            </View>
          ) : null}

          {editable ? (
            <View style={styles.footer}>
              <Feather name="check-circle" size={14} color={colors.sage} />
              <Muted size={13}>{t('editor.autosaved')}</Muted>
            </View>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: {
    padding: Spacing.lg,
    paddingBottom: Spacing.xl * 2,
    alignItems: 'center',
  },
  column: {
    width: '100%',
    maxWidth: MaxContentWidth,
    gap: Spacing.lg,
  },
  field: { gap: Spacing.sm },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: Spacing.sm,
  },
  dateCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: Spacing.md,
  },
  dateText: {
    fontSize: 16,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: Spacing.sm,
  },
  noteInput: {
    minHeight: 110,
    fontSize: 16,
    lineHeight: 23,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    fontFamily: Fonts.serifRegular,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.xs,
  },
  outlineHeart: { opacity: 0.9 },
  locked: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: Spacing.sm,
    padding: Spacing.md,
    borderRadius: Radius.lg,
  },
});
